// The Hub design & consistency list (Brian, 2026-12-09; tasks/todo.md), driven in a REAL BROWSER.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately — it needs playwright-core and a Chromium,
// like every browser-*.mjs. Run it by hand after touching any of the surfaces below:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-design-consistency.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// One section per task. Every colour is MEASURED against what is painted behind it (DESIGN.md
// §2.1: never judge a colour from a screenshot), in all four themes, at the review's two sizes:
// a 1568 × 713 laptop window and a 390 × 844 phone.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error(
    '\nThis check needs playwright-core, which is not a dependency of this repo.\n\n' +
    '  npm install --no-save playwright-core\n' +
    '  bash scripts/build.sh < /dev/null\n' +
    '  node scripts/browser-design-consistency.mjs\n\n' +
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

const results = [], measured = [];
const check = (c, m) => { results.push([!!c, m]); };
const only = process.argv[2];   // e.g. `node scripts/browser-design-consistency.mjs 4` runs section 4
const section = async (n, name, fn) => {
  if (only && String(n) !== only) return;
  try { await fn(); } catch (e) { check(false, `${n}. ${name}: crashed — ${e.message.split('\n')[0]}`); }
};

// ── colour ─────────────────────────────────────────────────────────────
const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
const over = (top, base) => [0, 1, 2].map(i => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// What a node's text reads against: its colour over every background behind it, down to the
// first opaque one (body, if nothing nearer is).
async function readsAt(page, sel) {
  const p = await page.evaluate(s => {
    const n = typeof s === 'string' ? document.querySelector(s) : s;
    if (!n) return null;
    const chain = [];
    for (let e = n; e; e = e.parentElement) {
      const bg = getComputedStyle(e).backgroundColor;
      chain.push(bg);
      const a = (bg.match(/[\d.]+/g) || [])[3];
      if (bg !== 'rgba(0, 0, 0, 0)' && (a == null || +a === 1)) break;
    }
    return { fg: getComputedStyle(n).color, chain };
  }, sel);
  if (!p) return 0;
  let base = rgba(p.chain[p.chain.length - 1]);
  if (base[3] !== 1) base = [255, 255, 255, 1];
  for (let i = p.chain.length - 2; i >= 0; i--) base = over(rgba(p.chain[i]), base);
  return ratio(over(rgba(p.fg), base), base);
}

const THEMES = ['light', 'dark', 'oled', 'halloween'];
const DESKTOP = { width: 1568, height: 713 }, PHONE = { width: 390, height: 844 };
const b = await chromium.launch({ executablePath: CHROME });

// Every request is answered here and recorded; nothing reaches the network. `fixtures` maps an
// `action=` to the JSON it returns, or `action&param=value` for one variant of it (checked
// first); anything else gets { ok: true }.
function pageMocks({ theme, user, fixtures, session }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    if (theme !== 'light') localStorage.setItem('darkFlavor', theme);
    localStorage.setItem('bioPromptDismissed', '1');
    localStorage.setItem('coachTipsDisabled', '1');
    for (const [k, v] of Object.entries(session || {})) sessionStorage.setItem(k, v);
  } catch (e) {}
  const calls = window.__calls = [];
  const real = window.fetch.bind(window);
  window.fetch = async (u, opt) => {
    const url = String(u && u.url || u);
    const action = (url.match(/[?&]action=([^&]+)/) || [])[1] || '';
    // The page's own files (Sign Studio's fonts and logo) come from this server, for real:
    // answering them with JSON would leave Sign Studio with no font, which blocks every print
    // and would make "an invalid sign can't print" pass for the wrong reason.
    if (!action && new URL(url, location.href).origin === location.origin) return real(u, opt);
    calls.push({ action, url, method: (opt && opt.method) || 'GET' });
    const J = x => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (action === 'auth-me') return J(user);
    const exact = Object.keys(fixtures || {}).find(k => k.includes('&') && url.includes('action=' + k));
    if (exact) return J(fixtures[exact]);
    if (fixtures && action in fixtures) return J(fixtures[action]);
    return J({ ok: true });
  };
}
const SUPER = { authenticated: true, email: 'b@example.com', name: 'Brian', role: 'superuser', associate: false,
  pages: {}, stores: [], businesses: [{ id: 'bl', name: 'Bargain Lane' }] };

async function open({ size = DESKTOP, theme = 'dark', user = SUPER, fixtures = {}, session = {}, page: start } = {}) {
  const phone = size.width < 1024;
  const ctx = await b.newContext({ viewport: size, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1,
    timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(pageMocks, { theme, user, fixtures, session });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function'
    && window.__calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  const got = await page.evaluate(() => ['dark', 'oled', 'halloween'].filter(c => document.documentElement.classList.contains(c)).join('+') || 'light');
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled', halloween: 'dark+halloween' }[theme],
        `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  if (start) await go(page, start);
  return { ctx, page, errs };
}
async function go(page, name) {
  await page.evaluate(n => window.navigateToPage(n), name);
  await page.waitForFunction(n => !document.getElementById('page-' + n).classList.contains('hidden'), name, { timeout: 5000 });
  await page.waitForTimeout(350);
}
const tag = (theme, size) => `[${theme} ${size.width}]`;

// ── 1. Price Scan and Products use the standard page app bar (DESIGN.md §3.3) ──────────────
// They were the only two pages whose title was plain ink and scrolled away with the page. Each
// is compared with Supply Request's bar, the reference, in the same theme: same font, colour,
// size, subtitle colour, and a bar that behaves like the reference on a long scroll.
await section(1, 'app bar', async () => {
  for (const theme of THEMES) for (const size of [DESKTOP, PHONE]) {
    const { ctx, page, errs } = await open({ size, theme });
    const ref = await page.evaluate(() => {
      const h = document.querySelector('#page-supply-request h1'), p = document.getElementById('sr-header-sub');
      const cs = getComputedStyle(h);
      return { font: cs.fontFamily, color: cs.color, size: cs.fontSize, tt: cs.textTransform, sub: getComputedStyle(p).color };
    });
    // A long page, then a long scroll of whatever actually scrolls; where does the bar end up?
    // 🛑 NOT "it stays at the top". Measured 2026-12-09: Supply Request's own bar scrolls away
    // too, like every page's. #main-scroll is overflow-y:auto, so it is the bars' sticky
    // container, but it grows to its content and never scrolls (the document does, §3.1), so
    // `sticky top-0` never engages anywhere. That is a shell fix of its own; this asks only
    // that these two bars do what the reference does, which holds before and after it.
    const scrolled = (n) => page.evaluate(n => {
      const pg = document.getElementById('page-' + n), bar = pg.querySelector('h1').closest('.sticky');
      const body = bar.nextElementSibling, pad = document.createElement('div');
      pad.style.height = '3000px'; body.appendChild(pad);
      const t0 = body.getBoundingClientRect().top, ms = document.getElementById('main-scroll');
      window.scrollTo(0, 900); if (ms) ms.scrollTop = 900;
      const r = { barTop: Math.round(bar.getBoundingClientRect().top), moved: Math.round(t0 - body.getBoundingClientRect().top) };
      window.scrollTo(0, 0); if (ms) ms.scrollTop = 0; pad.remove();
      return r;
    }, n);
    await go(page, 'supply-request');
    const refScroll = await scrolled('supply-request');
    for (const [name, label] of [['merch-scan', 'Price Scan'], ['merch-products', 'Products']]) {
      await go(page, name);
      const t = `${tag(theme, size)} ${label}:`;
      const h = await page.evaluate(n => {
        const pg = document.getElementById('page-' + n), h1 = pg.querySelector('h1'), bar = h1.closest('.sticky');
        const cs = getComputedStyle(h1);
        return { text: h1.textContent.trim(), font: cs.fontFamily, color: cs.color, size: cs.fontSize, tt: cs.textTransform,
          sub: getComputedStyle(h1.nextElementSibling).color, bar: !!bar,
          pos: bar && getComputedStyle(bar).position };
      }, name);
      check(h.bar && h.pos === 'sticky', `${t} the title is in a sticky app bar (${h.pos})`);
      check(h.font === ref.font && h.color === ref.color && h.size === ref.size && h.tt === ref.tt,
            `${t} title matches Supply Request's (${h.font.split(',')[0]} ${h.size} ${h.color} vs ${ref.font.split(',')[0]} ${ref.size} ${ref.color})`);
      check(h.sub === ref.sub, `${t} subtitle is the inkDim pair (${h.sub} vs ${ref.sub})`);
      const sub = await readsAt(page, `#page-${name} h1 + p`);
      check(sub >= 4.5, `${t} subtitle reads ${sub.toFixed(2)}:1`);
      const s = await scrolled(name);
      check(s.moved > 500 && s.barTop === refScroll.barTop,
            `${t} on a long scroll the bar does what Supply Request's does (${JSON.stringify(s)} vs ${JSON.stringify(refScroll)})`);
    }
    // Price Scan is an associate's phone page with a scanner on it: the bar must not push the
    // barcode box out of sight, and the box still has focus for the scanner's Enter.
    if (size === PHONE) {
      await go(page, 'merch-scan');
      await page.waitForTimeout(200);
      const f = await page.evaluate(() => {
        const r = document.getElementById('ps-input').getBoundingClientRect();
        const nav = document.getElementById('bottom-nav'), nr = nav && nav.offsetParent ? nav.getBoundingClientRect() : null;
        return { bottom: r.bottom, navTop: nr ? nr.top : innerHeight, focused: document.activeElement?.id };
      });
      check(f.bottom <= f.navTop, `${tag(theme, size)} Price Scan's barcode box is above the fold and the bottom bar (${Math.round(f.bottom)} ≤ ${Math.round(f.navTop)})`);
      check(f.focused === 'ps-input', `${tag(theme, size)} …and has focus on load (${f.focused})`);
      const n0 = await page.evaluate(() => window.__calls.filter(c => c.action === 'merch-scan').length);
      await page.keyboard.type('012345678905');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      const n1 = await page.evaluate(() => window.__calls.filter(c => c.action === 'merch-scan').length);
      check(n1 > n0, `${tag(theme, size)} …so a scanner's code + Enter looks it up with no tap first`);
    }
    check(!errs.length, `${tag(theme, size)} no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

// ── fixtures shared by the sections below ───────────────────────────────
const etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const camp = (id, store, spend, x = {}) => ({ id, name: `${store || 'Brand'} campaign ${id}`, accountId: 'a1', objective: 'OUTCOME_ENGAGEMENT',
  store, spend, impressions: spend * 80, clicks: spend * 2, ctr: 2.5, cpc: 0.5, status: 'ACTIVE', ...x });
const insights = (campaigns) => {
  const sp = campaigns.reduce((a, c) => a + c.spend, 0);
  return { topline: { spend: sp, impressions: sp * 80, clicks: sp * 2, ctr: 2.5, cpc: 0.5, dateStart: addDays(etToday, -7), dateStop: addDays(etToday, -1) },
    byAccount: [{ accountId: 'a1', accountName: 'Bargain Lane - Main', spend: sp, impressions: sp * 80, clicks: sp * 2, ctr: 2.5, cpc: 0.5 }], campaigns };
};
// Holland has spend only in the 90-day window: it closed Jul 25, and an old campaign can still
// fall inside 90 days. The Meta tag for Indy East is "Indianapolis".
const MK_FIX = {
  'marketing-insights': insights([camp('c1', 'Coliseum/Dupont', 400), camp('c2', 'Indianapolis', 250), camp('c3', 'Battle Creek', 120), camp('c4', 'Holland', 0)]),
  'marketing-insights&window=90d': insights([camp('c1', 'Coliseum/Dupont', 4000), camp('c2', 'Indianapolis', 2500), camp('c4', 'Holland', 310)]),
};
const LIVE_USER = { ...SUPER, businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true },
  { id: 'live', name: 'Live Sales', unitNoun: 'store', unitCount: 4, connected: true }] };
const LIVE_FIX = { 'live-sales': (() => {
  const channels = [], shows = [];
  for (let i = 1; i <= 6; i++) {
    const d = addDays(etToday, -i);
    channels.push({ channel: 'whatnot', store: 'BL1', date: d, total: 1000 + i, count: 2, meta: { items: 100 + i, shipments: 40, new_buyers: 5 } });
    channels.push({ channel: 'auction', store: 'BL14', date: d, total: 300, count: 50, meta: null });
    shows.push({ showId: 's' + i, title: '$1 Starts : Fashion Finds', store: 'BL1', date: d, startAt: d + 'T12:30:00Z',
      calculationStatus: 'GENERATED', sales: 1000 + i, orders: 50, buyers: 20, newBuyers: 3, viewers: 300, lost: null });
  }
  return { ok: true, units: [{ code: 'BL1', name: 'Coliseum' }, { code: 'BL14', name: 'Battle Creek' }, { code: 'BL16', name: 'Indy East' }],
    channels, shows, ledger: [], bl: [], calendar: [], recent: {},
    coverage: [{ channel: 'auction', first: addDays(etToday, -70), last: addDays(etToday, -1) }, { channel: 'whatnot', first: addDays(etToday, -70), last: addDays(etToday, -1) }],
    ledgerSync: { ready: true, through: new Date().toISOString(), error: null, waitingSince: null }, sync: { connected: true, lastRun: { at: new Date().toISOString() } } };
})() };

// The §4.3 neutral tile as the dashboard draws it (Matrix · Today), in the same theme: what a
// tile's chrome, label and value must compute to. Hidden is fine; computed colours still resolve.
const refTile = page => page.evaluate(() => {
  const v = document.getElementById('mx-cart'), tile = v.parentElement, l = v.previousElementSibling;
  const t = getComputedStyle(tile);
  return { bg: t.backgroundColor, border: t.borderTopColor, radius: t.borderTopLeftRadius,
    label: getComputedStyle(l).color, value: getComputedStyle(v).color };
});
const tileOf = (page, sel, lSel, vSel) => page.evaluate(([s, ls, vs]) => [...document.querySelectorAll(s)].map(t => {
  const c = getComputedStyle(t), w = ['Top', 'Right', 'Bottom', 'Left'].map(k => c['border' + k + 'Width']);
  const cols = ['Top', 'Right', 'Bottom', 'Left'].map(k => c['border' + k + 'Color']);
  return { bg: c.backgroundColor, border: cols[0], sameSides: new Set(w).size === 1 && new Set(cols).size === 1, width: w[3],
    radius: c.borderTopLeftRadius, label: getComputedStyle(t.querySelector(ls)).color, value: getComputedStyle(t.querySelector(vs)).color,
    text: t.querySelector(ls).textContent.trim() };
}), [sel, lSel, vSel]);
function sameAsRef(t, ref, what) {
  for (const x of t) {
    check(x.sameSides && x.width === '1px', `${what} "${x.text}": one hairline on every side, no coloured edge (${x.width})`);
    check(x.bg === ref.bg && x.border === ref.border && x.radius === ref.radius,
          `${what} "${x.text}": the §4.3 tile's ground, border and radius (${x.bg} ${x.border} ${x.radius} vs ${ref.bg} ${ref.border} ${ref.radius})`);
    check(x.label === ref.label && x.value === ref.value,
          `${what} "${x.text}": inkDim label, ink value (${x.label} / ${x.value} vs ${ref.label} / ${ref.value})`);
  }
}

// ── 2. Marketing KPI tiles and Live Sales overview tiles are the §4.3 neutral tile ─────────
await section(2, 'neutral tiles', async () => {
  for (const theme of THEMES) for (const size of [DESKTOP, PHONE]) {
    const t = tag(theme, size);
    {
      const { ctx, page, errs } = await open({ size, theme, fixtures: MK_FIX, page: 'marketing' });
      await page.waitForSelector('#mk-kpis button[data-jump]', { timeout: 5000 });
      const ref = await refTile(page);
      const tiles = await tileOf(page, '#mk-kpis button[data-jump]', 'div', 'div + div');
      check(tiles.length === 5, `${t} Marketing: five KPI tiles (${tiles.length})`);
      sameAsRef(tiles, ref, `${t} Marketing`);
      for (let i = 0; i < tiles.length; i++) {
        const r = await readsAt(page, `#mk-kpis > div:nth-child(${i + 1}) button div`);
        check(r >= 4.5, `${t} Marketing "${tiles[i].text}" label reads ${r.toFixed(2)}:1`);
      }
      check(await page.evaluate(() => document.querySelector('#mk-kpis [data-jump]').tagName) === 'BUTTON', `${t} Marketing: each tile is still a button`);
      await page.click('#mk-kpis [data-jump="clicks"]');
      await page.waitForTimeout(250);
      check(await page.evaluate(() => !document.getElementById('mk-panel-charts')?.classList.contains('hidden')),
            `${t} Marketing: …and a tile still jumps to Charts`);
      check(!errs.length, `${t} Marketing: no page errors (${errs.slice(0, 2).join(' | ')})`);
      await ctx.close();
    }
    {
      const { ctx, page, errs } = await open({ size, theme, user: LIVE_USER, fixtures: LIVE_FIX,
        session: { 'retjg.activeBusiness': 'live' }, page: 'live-overview' });
      await page.waitForSelector('#page-live-overview .lv-tile', { timeout: 5000 });
      const ref = await refTile(page);
      const tiles = await tileOf(page, '#page-live-overview .lv-tile', '.l', '.v');
      check(tiles.length === 4, `${t} Live Sales: four overview tiles (${tiles.length})`);
      sameAsRef(tiles, ref, `${t} Live Sales`);
      for (let i = 0; i < tiles.length; i++) {
        const r = await readsAt(page, `#page-live-overview .lv-tile:nth-child(${i + 1}) .l`);
        check(r >= 4.5, `${t} Live Sales "${tiles[i].text}" label reads ${r.toFixed(2)}:1`);
      }
      // The channel colours stay where they tell Whatnot from the auction: the split bar and its dots.
      const sw = await page.evaluate(() => [...document.querySelectorAll('#page-live-overview .lv-sw')].map(e => getComputedStyle(e).backgroundColor));
      const two = [...new Set(sw)];
      check(sw.length >= 2 && two.length === 2, `${t} Live Sales: the channel dots keep their two colours (${two.join(' / ')})`);
      check(!errs.length, `${t} Live Sales: no page errors (${errs.slice(0, 2).join(' | ')})`);
      await ctx.close();
    }
  }
});

// ── 3. One name per store: Marketing says Indy East; Holland only when it spent ─────────────
// The names maps themselves are pinned by scripts/test-store-names.mjs; this checks what the
// page draws from them.
await section(3, 'store names', async () => {
  for (const theme of ['dark', 'light']) {
    const t = `[${theme}]`;
    const { ctx, page, errs } = await open({ theme, fixtures: MK_FIX, page: 'marketing' });
    await page.waitForSelector('#mk-store-chips button', { timeout: 5000 });
    const chips = () => page.$$eval('#mk-store-chips button', bs => bs.map(x => x.textContent.trim()));
    const c7 = await chips();
    check(c7.includes('Indy East') && !c7.includes('Indianapolis'), `${t} Marketing's chips say Indy East (${c7.join(', ')})`);
    check(c7.includes('Coliseum/Dupont'), `${t} …and keep Coliseum/Dupont as one market`);
    check(!c7.includes('Holland'), `${t} no Holland chip in a window with no Holland spend`);
    // The Store column (mkStoreCell); a campaign's own NAME carries the Meta tag, as real ones do.
    const cells = await page.$$eval('#mk-panel-perf table tbody td > span.inline-flex', cs => cs.map(c => c.textContent.trim()));
    check(cells.includes('Indy East') && !cells.includes('Indianapolis'), `${t} the Campaigns table's Store column says Indy East too (${cells.join(', ')})`);
    // The filter still matches the Meta tag underneath.
    await page.evaluate(() => mkSetFilter('store', 'Indianapolis'));
    await page.waitForTimeout(200);
    const only = await page.$$eval('#mk-panel-perf table tbody tr', rs => rs.map(r => r.textContent));
    check(only.length >= 1 && only.every(x => x.includes('Indy East')), `${t} picking Indy East filters to its campaigns (${only.length})`);
    await page.evaluate(() => mkSetWindow('90d'));
    await page.waitForFunction(() => [...document.querySelectorAll('#mk-store-chips button')].some(x => x.textContent.trim() === 'Holland'), null, { timeout: 4000 }).catch(() => {});
    const c90 = await chips();
    check(c90.includes('Holland'), `${t} the 90-day window, which had Holland spend, shows its chip (${c90.join(', ')})`);
    check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

// ── 4. Sidebar: one group open at a time ───────────────────────────────────────────────────
// A superuser sees all four groups, the longest sidebar there is. At the review's 1568 × 713
// laptop window, every top-level item must be on screen with any one group open, with the
// list scrolled to the top (nothing shows that the sidebar scrolls).
await section(4, 'sidebar groups', async () => {
  const G = ['marketing', 'website', 'merch', 'inventory'];
  const { ctx, page, errs } = await open({ theme: 'dark', page: 'dashboard' });
  const state = () => page.evaluate(g => Object.fromEntries(g.map(n => [n, !document.getElementById(`nav-${n}-sub`).classList.contains('hidden')])), G);
  const openOnly = (s) => Object.entries(s).filter(([, v]) => v).map(([k]) => k).join(',') || 'none';
  check(openOnly(await state()) === 'none', `on Dashboard every group is closed (${openOnly(await state())})`);
  const offScreen = () => page.evaluate(() => {
    const nav = document.querySelector('#sidebar > nav'); nav.scrollTop = 0;
    const nb = nav.getBoundingClientRect(), lim = Math.min(nb.bottom, innerHeight);
    return [...nav.querySelectorAll('.nav-item:not(.nav-subitem)')].filter(e => e.offsetParent)
      .filter(e => e.getBoundingClientRect().bottom > lim + 0.5).map(e => e.textContent.trim().replace(/\s+/g, ' '));
  });
  for (const g of G) {
    await page.click(`#nav-${g}`);
    await page.waitForTimeout(80);
    const s = await state();
    check(openOnly(s) === g, `clicking ${g} opens it and closes the others (${openOnly(s)})`);
    // 🛑 MEASURED, NOT ASSERTED. The review's "every top-level item visible with any one group
    // open" cannot hold at 713px: the list's box is 363px (89 header, 209 footer: Report a
    // problem, account, Settings, Dark mode — 257 with Switch business), nine top-level items
    // are 428px with every group CLOSED, and Inventory alone is 311px. Reported to Brian with
    // options (2026-12-09); browser-sidebar-scroll.mjs proves the list scrolls to the end.
    measured.push(`1568×713, ${g} open: off screen until scrolled — ${(await offScreen()).join(', ') || 'none'}`);
  }
  await page.click('#nav-inventory');   // close the open one
  await page.waitForTimeout(80);
  check(openOnly(await state()) === 'none', `closing a group opens nothing else (${openOnly(await state())})`);
  // Navigation: the active page's group is open, the rest closed.
  for (const [pg, want] of [['bin-dump', 'inventory'], ['flow-calendar', 'marketing'], ['merch-signs', 'merch'], ['home-slides', 'website'], ['labor', 'none']]) {
    await page.click('#nav-marketing').catch(() => {});   // a different group left open first
    await go(page, pg);
    const s = openOnly(await state());
    check(s === want, `navigating to ${pg} leaves ${want === 'none' ? 'every group closed' : `only ${want} open`} (${s})`);
  }
  // The four old names still work for their callers.
  for (const [fn, g] of [['toggleMarketingMenu', 'marketing'], ['toggleWebsiteMenu', 'website'], ['toggleMerchMenu', 'merch'], ['toggleInventoryMenu', 'inventory']]) {
    await page.evaluate(f => window[f](true), fn);
    check(openOnly(await state()) === g, `window.${fn}(true) opens ${g} alone`);
    await page.evaluate(f => window[f](false), fn);
    check(openOnly(await state()) === 'none', `window.${fn}(false) closes it`);
  }
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 5. Sign Studio: no errors before anyone types ─────────────────────────────────────────
// A blank form is not a mistake. A field's message shows once it is touched (typed in or left)
// or Next is pressed; printing an invalid sign stays blocked exactly as before.
await section(5, 'sign studio messages', async () => {
  for (const size of [DESKTOP, PHONE]) {
    const t = `[${size.width}]`;
    const fresh = async () => {
      const o = await open({ size, theme: 'dark', page: 'merch-signs' });
      await o.page.waitForFunction(() => document.querySelector('#ss-root [data-preview] svg, #ss-root .ss-fail'), null, { timeout: 8000 });
      check(!(await o.page.$('#ss-root .ss-fail')), `${t} the sign font loaded (the print checks below mean something)`);
      return o;
    };
    const msgs = (page) => page.$$eval('#ss-root [data-msg]', ns => ns.filter(n => n.textContent.trim()).map(n => n.getAttribute('data-msg') + ': ' + n.textContent.trim()));
    const bad = (page) => page.$$eval('#ss-root .ss-inp.bad, #ss-root [aria-invalid="true"]', ns => ns.map(n => n.id));
    const step = (page) => page.$eval('#ss-root [aria-current="step"]', n => n.getAttribute('data-step'));
    {
      const { ctx, page, errs } = await fresh();
      check(!(await msgs(page)).length && !(await bad(page)).length, `${t} a fresh Sign Studio shows no messages (${(await msgs(page)).join(' | ')})`);
      const red = await page.$$eval('#ss-root *', ns => ns.filter(n => n.children.length === 0 && n.textContent.trim() && n.offsetParent
        && /: required|Enter a price/i.test(n.textContent)).map(n => n.textContent.trim()));
      check(!red.length, `${t} …and no "required" / "Enter a price" anywhere on it (${red.join(' | ')})`);
      // Typing then clearing the name shows its message; the price, untouched, still says nothing.
      await page.click('#ss-f-name-0');
      await page.keyboard.type('Shoes');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(150);
      let m = await msgs(page);
      check(m.length === 1 && /^name-0: .*required/.test(m[0]), `${t} typing then clearing the name shows its message, and only that (${m.join(' | ')})`);
      // Leaving a field touches it too.
      await page.click('#ss-f-price-0');
      await page.keyboard.press('Tab');
      await page.waitForTimeout(150);
      m = await msgs(page);
      check(m.some(x => /^price-0: /.test(x)), `${t} leaving the empty price shows its message (${m.join(' | ')})`);
      // Print is still blocked for an invalid sign, messages or not.
      await page.click('#ss-root [data-step="3"]');
      await page.waitForTimeout(250);
      const dis = await page.$$eval('#ss-root [data-print], #ss-root [data-pdf]', bs => bs.map(x => x.disabled));
      check(dis.length === 4 && dis.every(Boolean), `${t} Print and PDF are still off for an invalid sign (${dis})`);
      // Start a new sign clears what was touched.
      await page.click('#ss-root [data-new]');
      await page.waitForTimeout(250);
      check(await step(page) === '1' && !(await msgs(page)).length, `${t} Start a new sign is back to a clean step 1 (${(await msgs(page)).join(' | ')})`);
      check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
      await ctx.close();
    }
    {
      // Next on a blank form: both messages, the name focused, still on step 1.
      const { ctx, page, errs } = await fresh();
      await page.click('#ss-root [data-next]');
      await page.waitForTimeout(250);
      const m = await msgs(page);
      check(m.some(x => x.startsWith('name-0:')) && m.some(x => x.startsWith('price-0:')), `${t} Next on a blank form shows both messages (${m.join(' | ')})`);
      check(await page.evaluate(() => document.activeElement?.id) === 'ss-f-name-0', `${t} …focuses the name`);
      check(await step(page) === '1', `${t} …and stays on step 1`);
      // Filled in, Next moves on.
      await page.fill('#ss-f-name-0', 'Shoes');
      await page.fill('#ss-f-price-0', '2.50');
      await page.waitForTimeout(150);
      await page.click('#ss-root [data-next]');
      await page.waitForTimeout(250);
      check(await step(page) === '2', `${t} a valid step 1 and Next goes to step 2 (${await step(page)})`);
      // The control for "an invalid sign can't print": with the font loaded, a valid sign can.
      await page.click('#ss-root [data-step="3"]');
      await page.waitForTimeout(300);
      const on = await page.$$eval('#ss-root [data-print]', bs => bs.map(x => !x.disabled));
      check(on.length === 2 && on.some(Boolean), `${t} …and a valid sign prints (Print enabled: ${on})`);
      check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
      await ctx.close();
    }
  }
});

// ── 6. Inventory Viewer: never a blank page ────────────────────────────────────────────────
// Before Load: which store, and what Load does (it reads the live POS, so it never loads by
// itself). After a search with no matches: say which search.
const INV_FIX = { 'inventory-items': { ok: true, total: 3, hasMore: false, elements: [
  { id: 'i1', name: 'Kids Puzzle', code: '1001', price: 500, cost: 200, category: 'Toys', categories: ['Toys'], defaultTaxRates: true, modifiedTime: Date.now() - 864e5 },
  { id: 'i2', name: 'Coffee Beans', code: '1002', price: 900, cost: null, category: 'Food', categories: ['Food'], defaultTaxRates: true, modifiedTime: Date.now() - 864e5 },
  { id: 'i3', name: 'Desk Lamp', code: '1003', price: 2500, cost: 1100, category: 'Home', categories: ['Home'], defaultTaxRates: true, modifiedTime: Date.now() - 864e5 },
] } };
await section(6, 'inventory viewer', async () => {
  for (const theme of THEMES) for (const size of [DESKTOP, PHONE]) {
    const t = tag(theme, size);
    const { ctx, page, errs } = await open({ size, theme, fixtures: INV_FIX, page: 'inventory-viewer' });
    const vis = sel => page.$eval(sel, n => !!n.offsetParent && !n.classList.contains('hidden'));
    const txt = sel => page.$eval(sel, n => n.textContent.replace(/\s+/g, ' ').trim());
    check(await vis('#inv-view-empty'), `${t} before Load, the Viewer says what to do`);
    check(/Press Load to pull BL1 · Coliseum's Clover catalog/.test(await txt('#inv-view-empty')), `${t} …naming the selected store (${await txt('#inv-view-empty .t')})`);
    for (const sel of ['#inv-view-empty .t', '#inv-view-empty .d']) {
      const r = await readsAt(page, sel);
      check(r >= 4.5, `${t} "${sel.split(' ')[1]}" reads ${r.toFixed(2)}:1`);
    }
    await page.selectOption('#inv-view-store', 'BL14');
    check(/BL14 · Battle Creek/.test(await txt('#inv-view-empty')), `${t} picking another store renames it (${await txt('#inv-view-empty .t')})`);
    check(!(await page.evaluate(() => window.__calls.some(c => c.action === 'inventory-items'))), `${t} nothing loads until Load is pressed`);
    await page.click('#page-inventory-viewer .invp-right button:text-is("Load")', { timeout: 5000 });
    await page.waitForFunction(() => !document.getElementById('inv-view-table-wrap').classList.contains('hidden'), null, { timeout: 4000 }).catch(() => {});
    check(await vis('#inv-view-table-wrap') && !(await vis('#inv-view-empty')), `${t} after Load: the rows, and the prompt is gone`);
    await page.fill('#inv-view-search', 'zebra rug');
    await page.waitForTimeout(150);
    check((await txt('#inv-view-tbody')).startsWith('No items match “zebra rug”'), `${t} a search with no matches says so (${(await txt('#inv-view-tbody')).slice(0, 60)})`);
    await page.click('#page-inventory-viewer .invp-right button:text-is("Clear")', { timeout: 5000 });
    await page.waitForTimeout(150);
    check(await vis('#inv-view-empty') && !(await vis('#inv-view-table-wrap')), `${t} Clear brings the prompt back`);
    // The time is this device's last load of that store, and only past a few seconds.
    await page.evaluate(() => { localStorage.setItem('invLoadMs', JSON.stringify({ BL14: 12400, BL1: 1800 })); window.invViewEmpty(); });
    check(/Last time it took about 12 seconds/.test(await txt('#inv-view-empty .d')), `${t} a slow last load is quoted (${await txt('#inv-view-empty .d')})`);
    await page.selectOption('#inv-view-store', 'BL1');
    check(!/Last time/.test(await txt('#inv-view-empty .d')), `${t} …a quick one is not`);
    check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

// ── 7. Flow Calendar: after W52, say why the next year isn't there ────────────────────────
// The calendar is one fiscal year (F26), so in December nothing past W52 can be planned. Until
// an F27 source exists (Brian, 2026-12-09: none yet), the right edge says so, as a year break.
// F26's real shape (migration-016): W14–W52, 39 weeks, which the page's three 13-week quarter
// headers assume. The note's cell spans every row from the quarter row, so it relies on that too.
const FC_FIX = { 'flow-calendar': { ok: true, fiscalYear: 'F26', weeks: Array.from({ length: 39 }, (_, i) => ({ retail_week: 14 + i,
  week_start: addDays('2026-03-29', i * 7), week_end: addDays('2026-04-04', i * 7), special_event: i === 38 ? 'Christmas' : '',
  weekly_theme: 'Holiday', product_focus: '', dd_loyalty: '', flash_sale: '', weekend_event: '' })),
  segments: [{ id: 1, row_label: 'Seasonal', section: 'a', sort_order: 1, start_week: 48, end_week: 52, color: 'sl', label: 'Holiday' }] } };
await section(7, 'flow calendar', async () => {
  for (const theme of THEMES) for (const size of [DESKTOP, PHONE]) {
    const t = tag(theme, size);
    const { ctx, page, errs } = await open({ size, theme, fixtures: FC_FIX, page: 'flow-calendar' });
    await page.waitForSelector('#fc-tbl td.fc-next', { timeout: 5000 }).catch(() => {});
    const r = await page.evaluate(() => {
      const n = document.querySelector('#fc-tbl td.fc-next'), rows = [...document.querySelectorAll('#fc-tbl tr')];
      if (!n) return null;
      const wrap = document.getElementById('fc-wrap'); wrap.scrollLeft = wrap.scrollWidth;
      const nr = n.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
      const last = [...rows[1].children].pop().getBoundingClientRect();   // W52's header cell
      const tb = document.getElementById('fc-tbl').getBoundingClientRect();
      // Every row is as wide as the first, so the spanning cell did not push any row's cells along.
      const widths = rows.map(tr => Math.round([...tr.children].pop().getBoundingClientRect().right));
      return { text: n.textContent.replace(/\s+/g, ' ').trim(), rowspan: +n.getAttribute('rowspan'), rows: rows.length,
        afterW52: nr.left >= last.right - 1, inView: nr.right <= wr.right + 1 && nr.left >= wr.left,
        full: Math.abs(nr.top - tb.top) < 1 && Math.abs(nr.bottom - tb.bottom) < 1, left: getComputedStyle(n).borderLeftWidth,
        ragged: new Set(widths.slice(1)).size };
    });
    check(!!r, `${t} the calendar ends with a note after its last week`);
    if (r) {
      check(r.text === 'F27F27 calendar not loaded yet.', `${t} …which says "F27 calendar not loaded yet." under an F27 heading (${r.text})`);
      check(r.afterW52 && r.inView, `${t} …at the right edge, after W52, in view once scrolled there`);
      check(r.rowspan === r.rows && r.full && r.left === '2px', `${t} …a year break down every row (${r.rowspan}/${r.rows} rows, ${r.left} border)`);
      check(r.ragged === 1, `${t} …and every other row keeps its columns`);
      for (const sel of ['#fc-tbl td.fc-next', '#fc-tbl td.fc-next b']) {
        const c = await readsAt(page, sel);
        check(c >= 4.5, `${t} "${sel.endsWith('b') ? 'F27' : 'the note'}" reads ${c.toFixed(2)}:1`);
      }
    }
    check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

await b.close();
srv.close();
const failed = results.filter(([ok]) => !ok);
for (const [ok, m] of results) console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${m}`);
if (measured.length) console.log('\nMeasured:\n' + measured.map(m => '  ' + m).join('\n'));
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
