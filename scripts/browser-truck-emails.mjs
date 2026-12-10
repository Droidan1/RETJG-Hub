// Admin › Bargain Lane › Truck emails (Brian, 2026-12-10) — in a REAL BROWSER, on a desktop and at phone width,
// in light, dark and OLED.
//
// 🛑 NOT PART OF `scripts/test.sh` (it needs playwright-core and a Chromium). Run it by hand after a change:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-truck-emails.mjs
//
// scripts/test-truck-review-email.mjs pins the worker (who is mailed, who may change the list). This checks what a
// person meets and what was actually POSTED:
//   1. An admin has the tool; a manager never reaches Admin's Bargain Lane tools
//   2. The list and who ALWAYS gets it load; Add posts ONE address, lowercased, and clears the box
//   3. A typo, a duplicate and a superuser are refused before anything is sent, saying why
//   4. Remove asks first, naming the address (and, for a manager, the store they keep), then posts ONE address
//   5. A refusal from the worker is shown, not swallowed
//   + painted contrast ≥ 4.5:1 for every new text, in every theme, and nothing wider than a phone
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:\n  npm install --no-save playwright-core\n  bash scripts/build.sh\n  node scripts/browser-truck-emails.mjs\n');
  process.exit(2);
}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh first.'); process.exit(2); }
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PORT = 8099;
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, r));

const results = [], measured = [];
// TRE_SHOTS=<dir> saves a screenshot of the tool in each theme.
const SHOTS = process.env.TRE_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false }); };
const check = (c, m) => { results.push([!!c, m]); };

// ── colour ─────────────────────────────────────────────────────────────
const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
const over = (top, base) => [0, 1, 2].map(i => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// The text colour of `sel` against everything painted under it, composited from the page's own ground up.
async function contrast(page, sel, label, theme) {
  const got = await page.evaluate((s) => {
    const n = document.querySelector(s);
    if (!n) return null;
    const layers = [];
    for (let e = n; e; e = e.parentElement) layers.push(getComputedStyle(e).backgroundColor);
    layers.push(getComputedStyle(document.documentElement).backgroundColor);
    return { fg: getComputedStyle(n).color, layers };
  }, sel);
  if (!got) { check(false, `[${theme}] ${label}: ${sel} is not on the page`); return; }
  let bg = [255, 255, 255, 1];
  for (const l of got.layers.slice().reverse()) { const c = rgba(l); if (c[3] > 0) bg = over(c, bg); }
  const fg = over(rgba(got.fg), bg);
  const r = ratio(fg, bg);
  measured.push(`${theme.padEnd(5)}  ${label} ${r.toFixed(2)}:1`);
  check(r >= 4.5, `[${theme}] ${label} is ≥ 4.5:1 (${r.toFixed(2)}:1)`);
}

// ── the fake worker, run inside the page ───────────────────────────────
function pageMocks({ who, theme }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
  } catch (e) {}
  const M = window.__tre = {
    calls: [],
    emails: ['buyer@example.com', 'kevin@bargainlane.com'],
    always: [
      { email: 'bhoward@bargainlane.com', role: 'superuser', stores: null },
      { email: 'kevin@bargainlane.com', role: 'manager', stores: ['BL1'] },
      { email: 'alyson@bargainlane.com', role: 'manager', stores: ['BL1', 'BL4'] },
    ],
    refuse: null,
  };
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const API = 'https://api.retjghub.com/';
  const real = window.fetch;
  const payload = (extra) => Object.assign({ ok: true, emails: M.emails.slice(), max: 25, always: M.always,
    updated_by: 'sam@example.com', updated_at: '2026-12-10T15:00:00Z' }, extra || {});
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action');
    let body = {}; try { body = o.body ? JSON.parse(o.body) : {}; } catch (e) {}
    M.calls.push({ action, method: o.method || 'GET', body });
    switch (action) {
      case 'auth-me': return J(who);
      case 'truck-emails': {
        if ((o.method || 'GET') === 'GET') return J(payload());
        if (M.refuse) return J(M.refuse, 400);
        if (body.add) M.emails.push(String(body.add));
        if (body.remove) M.emails = M.emails.filter(e => e !== body.remove);
        return J(payload());
      }
      default: return J({ ok: false, error: 'not in this harness' }, 404);
    }
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const BL = [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }];
const MANAGER = { authenticated: true, email: 'kevin@bargainlane.com', name: 'Kevin R', role: 'manager', stores: ['BL1'], pages: {}, businesses: BL };
// Admin's rail reads businesses as objects (userBusinesses), as auth-me sends them.
const ADMIN = { authenticated: true, email: 'sam@example.com', name: 'Sam A', role: 'admin', stores: [], pages: {}, businesses: BL };

async function open({ who = ADMIN, theme = 'light', phone = false } = {}) {
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(`http://127.0.0.1:${PORT}`), r => r.abort());
  await page.addInitScript(pageMocks, { who, theme });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__tre.calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
    + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs };
}
async function openTool(page) {
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForFunction(() => !document.getElementById('page-admin-settings').classList.contains('hidden'), null, { timeout: 5000 });
  await page.evaluate(() => { window.__confirms = []; window.uiConfirm = async (m) => { window.__confirms.push(m); return true; }; });
  await page.evaluate(() => adOpenTool('truck-emails'));
  await page.waitForFunction(() => document.querySelectorAll('#tre-list tr[data-email]').length === 2, null, { timeout: 4000 });
}
const settle = page => page.waitForTimeout(300);
const posts = (page) => page.evaluate(() => window.__tre.calls.filter(c => c.action === 'truck-emails' && c.method === 'POST'));
// innerText, what is painted: the role note is a block under the address, a line break that textContent drops.
const text = async (page, sel) => ((await page.innerText(sel)) || '').trim().replace(/\s+/g, ' ');
const fitsPhone = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

// ── 1. Who has the tool ────────────────────────────────────────────────
await section('1. who has the tool', async () => {
  let { page, errs } = await open({ who: ADMIN });
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await settle(page);
  check(await page.evaluate(() => !!document.querySelector('#ad-rail .ad-item[data-tool="truck-emails"]:not(.ad-off)')), 'an admin has Truck emails in the rail');
  check(await page.evaluate(() => adAllowed('truck-emails')), "...and adAllowed lets them open it");
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  ({ page, errs } = await open({ who: MANAGER }));
  check(await page.evaluate(() => !adAllowed('truck-emails')), 'a manager is not allowed the tool');
  await page.evaluate(() => { try { adOpenTool('truck-emails'); } catch (e) {} });
  await settle(page);
  check(!(await page.evaluate(() => window.__tre.calls.some(c => c.action === 'truck-emails'))), '...and opening it by hand never asks the worker');
});

// ── 2–5. The tool, in each theme ───────────────────────────────────────
for (const [theme, phone] of [['light', false], ['dark', false], ['oled', true]]) {
  await section(`2. Truck emails [${theme}${phone ? ', phone' : ''}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme, phone });
    await openTool(page);
    check(/buyer@example\.com/.test(await text(page, '#tre-list')), `[${theme}] the list loads`);
    check(/Manager \(BL1\): this list adds every other store/.test(await text(page, '#tre-list tr[data-email="kevin@bargainlane.com"]')),
          `[${theme}] a listed manager is told what the list adds`);
    check(/bhoward@bargainlane\.com Superuser Every truck/.test(await text(page, '#tre-always')), `[${theme}] the superuser is shown as getting every truck`);
    check(/alyson@bargainlane\.com Manager BL1, BL4 trucks/.test(await text(page, '#tre-always')), `[${theme}] a manager with their stores`);
    check(/2 of 25 addresses\. Last changed Dec 10, 2026 by sam@example\.com\./.test(await text(page, '#tre-meta')), `[${theme}] how full and who changed it (${await text(page, '#tre-meta')})`);
    await contrast(page, '#tre-list tr td', 'listed address', theme);
    await contrast(page, '#tre-list .tre-why', 'listed note', theme);
    await contrast(page, '#tre-always tr td.dim', 'always: stores', theme);
    await contrast(page, '#tre-always .tre-why', 'always: role', theme);
    await contrast(page, '#tre-pane .tre-tbl thead th', 'table head', theme);
    await contrast(page, '#tre-meta', 'meta line', theme);
    await contrast(page, '#tre-pane .tre-h3', 'section heading', theme);

    // 3. Refused before sending.
    for (const [typed, why] of [['dock', /isn't an email address/], ['BUYER@example.com', /already on the list/], ['BHoward@bargainlane.com', /superuser and already gets every truck/], ['', /Type an email address/]]) {
      await page.fill('#tre-email', typed); await page.click('#tre-add'); await settle(page);
      check(why.test(await text(page, '#tre-status')), `[${theme}] "${typed}" is refused, saying why (${await text(page, '#tre-status')})`);
    }
    check((await posts(page)).length === 0, `[${theme}] 🔑 and nothing was sent for any of them`);
    await contrast(page, '#tre-status', 'refusal line', theme);

    // 2. Add one, with the Enter key (the form submits).
    await page.fill('#tre-email', '  Dock@Example.com ');
    await page.press('#tre-email', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('#tre-list tr[data-email]').length === 3, null, { timeout: 4000 });
    const add = (await posts(page))[0];
    check(add && JSON.stringify(add.body) === JSON.stringify({ add: 'dock@example.com' }), `[${theme}] Add posts ONE address, trimmed and lowercased (${JSON.stringify(add && add.body)})`);
    check(await page.inputValue('#tre-email') === '', `[${theme}] the box is cleared`);
    check(/Added dock@example\.com/.test(await text(page, '#tre-status')), `[${theme}] and says so`);
    await contrast(page, '#tre-status', 'added line', theme);
    await shot(page, `truck-emails-${theme}${phone ? '-phone' : ''}`);

    // 4. Remove: a manager keeps their store, and the confirm says so.
    await page.click('#tre-list tr[data-email="kevin@bargainlane.com"] button');
    await page.waitForFunction(() => !document.querySelector('#tre-list tr[data-email="kevin@bargainlane.com"]'), null, { timeout: 4000 });
    const conf = await page.evaluate(() => window.__confirms[0] || '');
    check(/kevin@bargainlane\.com/.test(conf) && /still get BL1 trucks/.test(conf), `[${theme}] Remove asks first, naming the address and the store they keep (${conf.replace(/\n/g, ' ')})`);
    const rm = (await posts(page)).pop();
    check(rm && JSON.stringify(rm.body) === JSON.stringify({ remove: 'kevin@bargainlane.com' }), `[${theme}] Remove posts ONE address`);
    check(/Removed kevin@bargainlane\.com/.test(await text(page, '#tre-status')), `[${theme}] and says so`);

    // 5. A refusal from the worker is shown.
    await page.evaluate(() => { window.__tre.refuse = { error: 'At most 25 addresses', code: 'TOO_MANY' }; });
    await page.fill('#tre-email', 'late@example.com'); await page.click('#tre-add');
    await page.waitForFunction(() => /list is full/.test(document.getElementById('tre-status').textContent), null, { timeout: 4000 });
    check(true, `[${theme}] the worker's refusal is shown`);
    check(!(await page.isDisabled('#tre-add')), `[${theme}] and Add works again after it`);

    if (phone) check(await fitsPhone(page), `[${theme}] nothing is wider than the phone`);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

await b.close();
srv.close();
if (measured.length) console.log('Painted contrast:\n  ' + measured.join('\n  '));
const bad = results.filter(r => !r[0]);
for (const [okk, m] of results) if (!okk) console.log('  FAIL ' + m);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
