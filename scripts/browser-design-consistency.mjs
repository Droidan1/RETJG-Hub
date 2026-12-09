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

const results = [];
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
// `action=` to the JSON it returns; anything else gets { ok: true }.
function pageMocks({ theme, user, fixtures }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    if (theme !== 'light') localStorage.setItem('darkFlavor', theme);
    localStorage.setItem('bioPromptDismissed', '1');
    localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  const calls = window.__calls = [];
  window.fetch = async (u, opt) => {
    const url = String(u && u.url || u);
    const action = (url.match(/[?&]action=([^&]+)/) || [])[1] || '';
    calls.push({ action, url, method: (opt && opt.method) || 'GET' });
    const J = x => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    if (action === 'auth-me') return J(user);
    if (fixtures && action in fixtures) return J(fixtures[action]);
    return J({ ok: true });
  };
}
const SUPER = { authenticated: true, email: 'b@example.com', name: 'Brian', role: 'superuser', associate: false,
  pages: {}, stores: [], businesses: [{ id: 'bl', name: 'Bargain Lane' }] };

async function open({ size = DESKTOP, theme = 'dark', user = SUPER, fixtures = {}, page: start } = {}) {
  const phone = size.width < 1024;
  const ctx = await b.newContext({ viewport: size, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1,
    timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(pageMocks, { theme, user, fixtures });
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

await b.close();
srv.close();
const failed = results.filter(([ok]) => !ok);
for (const [ok, m] of results) console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${m}`);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
