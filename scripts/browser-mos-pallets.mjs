// Mark Out of Stock: whole pallets, FW2, and Admin › MOS pallets (migration-109, Brian 2026-12-09) — in a REAL
// BROWSER, at phone width and on a desktop, in light, dark and OLED.
//
// 🛑 NOT PART OF `scripts/test.sh` (it needs playwright-core and a Chromium). Run it by hand after a change:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-mos-pallets.mjs
//
// scripts/test-mos-pallets.mjs pins the worker. This checks what a person meets and what was actually POSTED:
//   1. FW2 is in the store picker for an admin, and not for a manager
//   2. Sticker | Pallet: the pallet list fills the picker; a pick claims the store and the Save button names it
//   3. Scan pallet tag: a match picks the pallet and its barcode is sent; no match asks for a pick; a failed read says so
//   4. "All stores" refuses a pallet as it refuses a sticker; a store change moves a picked pallet to the new store
//   5. The log draws a pallet line as a pallet (chip, no retail, pallets not units)
//   6. Admin › MOS pallets: list, add, edit, delete, and a bulk paste checked before it can be saved (managers never
//      reach Admin; the worker refuses them the writes — test-mos-pallets)
//   + painted contrast ≥ 4.5:1 for every new text, in every theme, and nothing wider than a phone
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:\n  npm install --no-save playwright-core\n  bash scripts/build.sh\n  node scripts/browser-mos-pallets.mjs\n');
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
const PORT = 8097;
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, r));

const results = [], measured = [];
// MP_SHOTS=<dir> saves a screenshot at the two moments worth looking at (a matched scan; a bulk preview).
const SHOTS = process.env.MP_SHOTS || '';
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
  const ground = got.layers.slice().reverse();
  for (const l of ground) { const c = rgba(l); if (c[3] > 0) bg = over(c, bg); }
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
  const M = window.__mp = {
    calls: [],
    pallets: [
      { id: 1, name: 'PALLET AMAZON IND8', item_no: '50201', cost_cents: 12550, updated_by: 'sam@example.com', updated_at: '2026-12-09T15:00:00Z' },
      { id: 2, name: 'GM MIXED & SEASONAL', item_no: null, cost_cents: 9000, updated_by: 'sam@example.com', updated_at: '2026-12-08T15:00:00Z' },
    ],
    scan: { ok: true, fields: { barcode: 'PRM-10490-30', item_no: '50201', pallet_name: 'PALLET AMAZON IND8' }, read: 3, of: 8,
            match: null, match_by: 'item' },
    scanStatus: 200,
    rows: [],
  };
  M.scan.match = M.pallets[0];
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const API = 'https://api.retjghub.com/';
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action');
    let body = {}; try { body = o.body ? JSON.parse(o.body) : {}; } catch (e) {}
    M.calls.push({ action, url: s, body });
    switch (action) {
      case 'auth-me': return J(who);
      case 'mos-list': {
        const months = M.rows.length ? [{ month: '2026-12', lines: M.rows.length, units: 0, pallets: M.rows.reduce((a, r) => a + r.qty, 0),
          cost_cents: M.rows.reduce((a, r) => a + r.qty * r.unit_cost_cents, 0), retail_cents: 0, shrink_cents: 0, store_use_cents: 0,
          lines_without_cost: 0, lines_without_price: 0 }] : [];
        return J({ ok: true, rows: M.rows, months, truncated: false });
      }
      case 'mos-pallets': return J({ ok: true, pallets: M.pallets });
      case 'mos-pallet-scan': return M.scanStatus === 200 ? J(M.scan) : J({ error: 'Could not read that photo' }, M.scanStatus);
      case 'mos-log': {
        const p = M.pallets.find(x => x.id === body.pallet_id) || {};
        return J({ ok: true, id: 900 + M.calls.length, store: body.store, kind: 'pallet', code: body.barcode || 'PALLET',
                   item_no: p.item_no || '', description: p.name, qty: body.qty, unit_cost_cents: p.cost_cents, unit_price_cents: null });
      }
      case 'mos-pallets-save': {
        let added = 0;
        for (const r of body.rows || []) {
          const i = M.pallets.findIndex(p => (r.id && p.id === r.id) || p.name.toUpperCase() === String(r.name).toUpperCase());
          const row = { id: i >= 0 ? M.pallets[i].id : 100 + M.pallets.length, name: r.name, item_no: r.item_no || null,
            cost_cents: Math.round(Number(String(r.cost).replace(/[$,]/g, '')) * 100), updated_by: 'sam@example.com', updated_at: new Date().toISOString() };
          if (i >= 0) M.pallets[i] = row; else { M.pallets.push(row); added++; }
        }
        return J({ ok: true, saved: (body.rows || []).length, added, updated: (body.rows || []).length - added });
      }
      case 'mos-pallets-delete': M.pallets = M.pallets.filter(p => p.id !== body.id); return J({ ok: true, id: body.id });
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
const MANAGER = { authenticated: true, email: 'alex@example.com', name: 'Alex M', role: 'manager', stores: ['BL1', 'BL4'], pages: {}, businesses: ['bl'] };
// Admin's rail reads businesses as objects (userBusinesses), as auth-me sends them.
const ADMIN = { authenticated: true, email: 'sam@example.com', name: 'Sam A', role: 'admin', stores: [], pages: {},
  businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }] };
const PHOTO = path.join(repo, 'icon-192.png');

async function open({ who = MANAGER, theme = 'light', phone = true, to = 'mos' } = {}) {
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(`http://127.0.0.1:${PORT}`), r => r.abort());
  await page.addInitScript(pageMocks, { who, theme });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__mp.calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  await page.evaluate((p) => window.navigateToPage(p), to);
  await page.waitForFunction((p) => !document.getElementById('page-' + p).classList.contains('hidden'), to, { timeout: 5000 });
  await page.waitForTimeout(400);
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
    + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs };
}
const settle = page => page.waitForTimeout(300);
const calls = (page, action) => page.evaluate(a => window.__mp.calls.filter(c => c.action === a), action);
const text = async (page, sel) => ((await page.textContent(sel)) || '').trim().replace(/\s+/g, ' ');
const fitsPhone = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const pallet = async page => { await page.click('#mos-mode-pallet'); await page.waitForFunction(() => document.querySelectorAll('#mos-pallet option').length > 1, null, { timeout: 4000 }); };

// ── 1. FW2 in the store picker ─────────────────────────────────────────
await section('1. FW2 in the picker', async () => {
  let { page, errs } = await open({ who: ADMIN });
  const opts = await page.$$eval('#mos-store option', os => os.map(o => [o.value, o.textContent]));
  check(opts.some(([v, t]) => v === 'FW2' && /FW2/.test(t)), `an admin's picker has FW2 (${opts.map(o => o[0]).join(',')})`);
  check(opts.findIndex(o => o[0] === 'FW2') === opts.length - 1, 'after the stores');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  ({ page, errs } = await open({ who: MANAGER }));
  const mopts = await page.$$eval('#mos-store option', os => os.map(o => o.value));
  check(!mopts.includes('FW2'), `🛑 a manager's picker has no FW2 (${mopts.join(',')})`);
});

// ── 2–4. The pallet side, in every theme ───────────────────────────────
for (const theme of ['light', 'dark', 'oled']) {
  await section(`2. pallet entry [${theme}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme });
    check(await page.isVisible('#mos-sticker-sec') && !(await page.isVisible('#mos-pallet-sec')), `[${theme}] the page opens on Sticker`);
    await pallet(page);
    check(!(await page.isVisible('#mos-sticker-sec')) && await page.isVisible('#mos-pallet-sec'), `[${theme}] Pallet swaps the sticker fields for the pallet ones`);
    check(await text(page, '#mos-qty-l') === 'Pallets' && await text(page, '#mos-what-l') === 'The pallet', `[${theme}] the quantity reads Pallets`);
    const names = await page.$$eval('#mos-pallet option', os => os.map(o => o.textContent));
    check(names.length === 3 && names[2] === 'GM MIXED & SEASONAL · $90.00', `[${theme}] the list fills the picker, & printed as & (${names.join(' | ')})`);
    // Pick → claims BL1 (the admin's first store), names it, totals the cost.
    await page.selectOption('#mos-pallet', '1'); await settle(page);
    check(await text(page, '#mos-save') === 'Mark out at Coliseum', `[${theme}] a pick claims the store and the button names it (${await text(page, '#mos-save')})`);
    check(await page.isDisabled('#mos-save'), `[${theme}] ...but Save waits for a reason`);
    await page.click('#mos-qty + button'); await settle(page);
    check(await text(page, '#mos-v-cost') === 'Cost$251.00' || (await text(page, '#mos-v-cost')).endsWith('$251.00'),
          `[${theme}] 2 pallets × $125.50 = $251.00 (${await text(page, '#mos-v-cost')})`);
    check(/none for a pallet/.test(await text(page, '#mos-v-retail')), `[${theme}] retail: none for a pallet`);
    await page.click('#mos-reasons .mos-rz[data-r="Damaged"]'); await settle(page);
    check(!(await page.isDisabled('#mos-save')), `[${theme}] with a reason, Save is on`);
    await contrast(page, '#mos-mode-pallet', 'Pallet switch, pressed', theme);
    await contrast(page, '#mos-mode-sticker', 'Sticker switch, not pressed', theme);
    await contrast(page, '#mos-pallet', 'pallet picker text', theme);
    await contrast(page, '#mos-qty-l', 'Pallets label', theme);
    check(await fitsPhone(page), `[${theme}] nothing is wider than the phone`);
    await page.click('#mos-save'); await settle(page);
    const logs = await calls(page, 'mos-log');
    check(logs.length === 1 && JSON.stringify(logs[0].body) === JSON.stringify({ store: 'BL1', kind: 'pallet', pallet_id: 1, qty: 2, reason: 'Damaged' }),
          `[${theme}] 🔑 POSTED exactly the pallet, the claimed store, qty and reason, no barcode without a scan (${JSON.stringify(logs[0] && logs[0].body)})`);
    check(/^Marked out at Coliseum · 2 pallets of PALLET AMAZON IND8 · \$251\.00 cost$/.test(await text(page, '#mos-status')),
          `[${theme}] the green line says what was written (${await text(page, '#mos-status')})`);
    await contrast(page, '#mos-status', 'saved line', theme);
    check(await page.inputValue('#mos-pallet') === '' && await page.isDisabled('#mos-save'), `[${theme}] the form is clear for the next pallet`);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });

  await section(`3. scanning a pallet tag [${theme}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme });
    await pallet(page);
    let chooser = false;
    page.on('filechooser', () => { chooser = true; });
    await page.click('#mos-ptag-btn'); await page.waitForTimeout(300);
    const cam = await page.evaluate(() => document.getElementById('hub-cam').open);
    check(chooser !== cam, `[${theme}] Scan pallet tag opens the camera / file picker`);
    if (cam) await page.click('#hc-cancel');
    await page.setInputFiles('#mos-ptag', PHOTO);
    await page.waitForFunction(() => !document.getElementById('mos-ptag-read').hidden, null, { timeout: 5000 });
    const scans = await calls(page, 'mos-pallet-scan');
    check(scans.length === 1 && scans[0].body.media_type === 'image/jpeg' && scans[0].body.image_b64.length > 100, `[${theme}] the photo is sent shrunk to JPEG`);
    check(await page.inputValue('#mos-pallet') === '1', `[${theme}] 🔑 a matched tag picks the pallet`);
    check(await text(page, '#mos-pt-barcode') === 'PRM-10490-30' && await text(page, '#mos-pt-cost') === '$125.50', `[${theme}] the read and the cost are shown`);
    check(await text(page, '#mos-ptag-src') === 'Matched by item #', `[${theme}] ...and how it matched`);
    check(!(await page.isVisible('#mos-ptag-nomatch')), `[${theme}] no "no match" note`);
    await page.evaluate(() => document.getElementById('mos-ptag-read').scrollIntoView({ block: 'center' }));
    await shot(page, `mos-pallet-scan-${theme}`);
    await contrast(page, '#mos-pt-barcode', 'tag barcode', theme);
    await contrast(page, '#mos-ptag-src', 'matched-by note', theme);
    await page.click('#mos-reasons .mos-rz[data-r="Stolen"]'); await settle(page);
    await page.click('#mos-save'); await settle(page);
    const log = (await calls(page, 'mos-log'))[0];
    check(log && log.body.barcode === 'PRM-10490-30' && log.body.pallet_id === 1, `[${theme}] 🔑 the tag's barcode is sent with the line (${JSON.stringify(log && log.body)})`);
    check(await page.isHidden('#mos-ptag-read'), `[${theme}] and the read is cleared after the save`);

    // No match: the person picks, and the note says so.
    await page.evaluate(() => { window.__mp.scan = { ok: true, fields: { barcode: null, item_no: '77777', pallet_name: 'SOMETHING ELSE' }, read: 2, of: 8, match: null, match_by: null }; });
    await page.setInputFiles('#mos-ptag', PHOTO);
    await page.waitForFunction(() => !document.getElementById('mos-ptag-read').hidden, null, { timeout: 5000 });
    await settle(page);
    check(await page.inputValue('#mos-pallet') === '' && await page.isVisible('#mos-ptag-nomatch'), `[${theme}] no match: nothing picked, and a note asks for a pick`);
    check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'mos-pallet'), `[${theme}] ...with the picker focused`);
    check(await text(page, '#mos-pt-barcode') === 'not read', `[${theme}] a field the tag did not give says "not read"`);
    await contrast(page, '#mos-ptag-nomatch h4', 'no-match note', theme);
    await contrast(page, '#mos-pt-barcode', '"not read"', theme);
    await page.selectOption('#mos-pallet', '2'); await settle(page);
    check(await page.isHidden('#mos-ptag-nomatch') && await text(page, '#mos-pt-cost') === '$90.00', `[${theme}] picking one clears the note and shows its cost`);

    // A failed read says so and keeps the form usable.
    await page.evaluate(() => { window.__mp.scanStatus = 502; });
    await page.setInputFiles('#mos-ptag', PHOTO);
    await page.waitForFunction(() => /Couldn't read the tag/.test(document.getElementById('mos-status').textContent), null, { timeout: 5000 });
    check(/Pick the pallet from the list/.test(await text(page, '#mos-status')) && !(await page.isDisabled('#mos-ptag-btn')), `[${theme}] a failed read says what to do, and Scan works again`);
    await contrast(page, '#mos-status', 'failed-read line', theme);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

await section('4. All stores, and a store change', async () => {
  const { page, errs } = await open({ who: ADMIN });
  await pallet(page);
  await page.selectOption('#mos-store', 'ALL'); await settle(page);
  await page.selectOption('#mos-pallet', '1'); await settle(page);
  check(/^Pick the store this is being marked out at first\.$/.test(await text(page, '#mos-status')), 'on All stores, a pallet pick is refused and says why');
  check(await page.inputValue('#mos-pallet') === '' && await page.isDisabled('#mos-save'), '...and nothing is picked');
  let chooser = false;
  page.on('filechooser', () => { chooser = true; });
  await page.click('#mos-ptag-btn'); await page.waitForTimeout(400);
  check(!chooser && !(await page.evaluate(() => document.getElementById('hub-cam').open)), '🛑 Scan pallet tag refuses on All stores too — no camera opens');
  // FW2: pick, then the button names the warehouse, and the POST says FW2.
  await page.selectOption('#mos-store', 'FW2'); await settle(page);
  await page.selectOption('#mos-pallet', '2'); await settle(page);
  check(await text(page, '#mos-save') === 'Mark out at FW2 (warehouse)', `FW2 is named on the button (${await text(page, '#mos-save')})`);
  // A store change keeps the pallet and moves it.
  await page.selectOption('#mos-store', 'BL4'); await settle(page);
  check(await page.inputValue('#mos-pallet') === '2' && await text(page, '#mos-save') === 'Mark out at Dupont', `🔑 a store change keeps the pallet and moves it to the new store (${await text(page, '#mos-save')})`);
  await page.selectOption('#mos-store', 'FW2'); await settle(page);
  await page.click('#mos-reasons .mos-rz[data-r="Store Use"]'); await settle(page);
  await page.click('#mos-save'); await settle(page);
  const log = (await calls(page, 'mos-log'))[0];
  check(log && log.body.store === 'FW2' && log.body.pallet_id === 2, `🔑 marked out at FW2 (${JSON.stringify(log && log.body)})`);
  // Back to Sticker: the sticker fields return and nothing pallet-shaped is left.
  await page.click('#mos-mode-sticker'); await settle(page);
  check(await page.isVisible('#mos-code') && await text(page, '#mos-qty-l') === 'Quantity', 'Sticker brings the sticker fields back');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 5. The log ─────────────────────────────────────────────────────────
for (const theme of ['light', 'dark']) {
  await section(`5. a pallet in the log [${theme}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme });
    await page.evaluate(() => {
      window.__mp.rows = [{ id: 7, store: 'FW2', code: 'PRM-10490-30', item_no: '50201', description: 'PALLET AMAZON IND8', qty: 3,
        unit_cost_cents: 12550, unit_price_cents: null, reason: 'Damaged', logged_by: 'sam@example.com',
        logged_at: new Date().toISOString(), kind: 'pallet', month: '2026-12' }];
    });
    await page.evaluate(() => window.mosLoad()); await settle(page);
    const today = await text(page, '#mos-today');
    check(/Pallet\s*PRM-10490-30/.test(today) && /none for a pallet/.test(today), `[${theme}] today's line shows a Pallet chip and no retail (${today.slice(0, 90)})`);
    check(/3 pallets/.test(await text(page, '#mos-today-meta')) && !/units/.test(await text(page, '#mos-today-meta')),
          `[${theme}] today counts pallets, not units (${await text(page, '#mos-today-meta')})`);
    await contrast(page, '#mos-today .mos-kind', 'Pallet chip', theme);
    await page.click('#mos-tab-log'); await settle(page);
    check(/3 pallets/.test(await text(page, '#mos-months .mos-mo-meta')), `[${theme}] the month says pallets (${await text(page, '#mos-months .mos-mo-meta')})`);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

// ── 6. Admin › MOS pallets ─────────────────────────────────────────────
for (const [theme, phone] of [['light', false], ['dark', false], ['oled', true]]) {
  await section(`6. Admin › MOS pallets [${theme}${phone ? ', phone' : ''}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme, phone, to: 'admin-settings' });
    await page.evaluate(() => { window.__confirms = []; window.uiConfirm = async (m) => { window.__confirms.push(m); return true; }; });
    check(await page.evaluate(() => !!document.querySelector('#ad-rail .ad-item[data-tool="mos-pallets"]:not(.ad-off)')), `[${theme}] an admin has the tool`);
    await page.evaluate(() => adOpenTool('mos-pallets'));
    await page.waitForFunction(() => document.querySelectorAll('#mp-list tr[data-id]').length === 2, null, { timeout: 4000 });
    check(/2 pallets/.test(await text(page, '#mp-count')), `[${theme}] the list loads`);
    check(/GM MIXED & SEASONAL/.test(await text(page, '#mp-list')), `[${theme}] & printed as &`);
    await contrast(page, '#mp-list tr td', 'pallet name', theme);
    await contrast(page, '#mp-list tr td.dim', 'changed column', theme);
    await contrast(page, '#mp-pane .mp-tbl thead th', 'table head', theme);
    // Add one.
    await page.fill('#mp-name', 'Toys Mixed'); await page.fill('#mp-cost', '45'); await page.fill('#mp-item', '50100');
    await page.click('#mp-add');
    await page.waitForFunction(() => document.querySelectorAll('#mp-list tr[data-id]').length === 3, null, { timeout: 4000 });
    const add = (await calls(page, 'mos-pallets-save'))[0];
    check(add && JSON.stringify(add.body) === JSON.stringify({ rows: [{ name: 'Toys Mixed', cost: '45', item_no: '50100' }] }), `[${theme}] Add posts one row (${JSON.stringify(add && add.body)})`);
    check(/Added Toys Mixed · \$45\.00 a pallet/.test(await text(page, '#mp-status')), `[${theme}] and says so (${await text(page, '#mp-status')})`);
    await contrast(page, '#mp-status', 'added line', theme);
    // A bad cost is refused before anything is sent.
    await page.fill('#mp-name', 'Shoes'); await page.fill('#mp-cost', 'abc'); await page.click('#mp-add'); await settle(page);
    check((await calls(page, 'mos-pallets-save')).length === 1 && /cost of one pallet/.test(await text(page, '#mp-status')), `[${theme}] a bad cost sends nothing and says why`);
    await contrast(page, '#mp-status', 'refusal line', theme);
    // Edit.
    await page.click('#mp-list tr[data-id="2"] button:has-text("Edit")'); await settle(page);
    check(await page.inputValue('#mp-name') === 'GM MIXED & SEASONAL' && await page.inputValue('#mp-cost') === '90.00' && await text(page, '#mp-add') === 'Save pallet',
          `[${theme}] Edit fills the form`);
    await contrast(page, '#mp-list tr.mp-editing td', 'row being edited', theme);
    await page.fill('#mp-cost', '95.5'); await page.click('#mp-add');
    await page.waitForFunction(() => /\$95\.50/.test(document.getElementById('mp-list').textContent), null, { timeout: 4000 });
    const ed = (await calls(page, 'mos-pallets-save'))[1];
    check(ed && ed.body.rows[0].id === 2, `[${theme}] an edit is sent by id`);
    // Delete.
    await page.click('#mp-list tr[data-id="1"] button:has-text("Delete")');
    await page.waitForFunction(() => !document.querySelector('#mp-list tr[data-id="1"]'), null, { timeout: 4000 });
    check((await page.evaluate(() => window.__confirms.length)) === 1 && /PALLET AMAZON IND8/.test(await page.evaluate(() => window.__confirms[0])),
          `[${theme}] Delete asks first, naming the pallet`);
    // Bulk: a header, tabs from a sheet, a quoted CSV name with a comma, a bad line.
    const paste = 'Item #\tPallet Name\tCost\n50201\tPallet Amazon IND8\t$130.00\n\tShoes\t1,200\n\tBad One\tfree';
    await page.fill('#mp-paste', paste); await settle(page);
    check(/1 line to fix/.test(await text(page, '#mp-bulk-sum')) && await page.isDisabled('#mp-bulk-save'), `[${theme}] 🛑 one bad line holds the whole save (${await text(page, '#mp-bulk-sum')})`);
    check(/"free" is not a cost/.test(await text(page, '#mp-preview')), `[${theme}] and the preview names it`);
    await contrast(page, '#mp-preview td.bad', 'problem line', theme);
    await contrast(page, '#mp-bulk-sum', 'to-fix summary', theme);
    await page.fill('#mp-paste', 'Name, Cost, Item #\n"Pallet, Big", 10, X1\nGM MIXED & SEASONAL, 95.50\nToys Mixed, 50'); await settle(page);
    const sum = await text(page, '#mp-bulk-sum');
    check(/1 new · 1 changes a pallet · 1 already listed as is/.test(sum), `[${theme}] the preview counts what happens (${sum})`);
    check(/Cost \$45\.00 → \$50\.00/.test(await text(page, '#mp-preview')), `[${theme}] and shows a cost change`);
    await page.evaluate(() => document.getElementById('mp-paste').scrollIntoView({ block: 'start' }));
    await shot(page, `admin-mos-pallets-${theme}${phone ? '-phone' : ''}`);
    await contrast(page, '#mp-preview td.new', '"Added"', theme);
    await contrast(page, '#mp-preview td.upd', 'cost change', theme);
    check(await text(page, '#mp-bulk-save') === 'Save 2 pallets' && !(await page.isDisabled('#mp-bulk-save')), `[${theme}] Save names how many`);
    await page.click('#mp-bulk-save');
    await page.waitForFunction(() => /Saved:/.test(document.getElementById('mp-bulk-sum').textContent), null, { timeout: 4000 });
    const bulk = (await calls(page, 'mos-pallets-save')).pop();
    check(bulk && JSON.stringify(bulk.body.rows) === JSON.stringify([{ name: 'Pallet, Big', cost: '10', item_no: 'X1' }, { name: 'Toys Mixed', cost: '50', item_no: '' }]),
          `[${theme}] 🔑 only the new and changed rows are sent, the quoted comma kept (${JSON.stringify(bulk && bulk.body.rows)})`);
    check(await page.inputValue('#mp-paste') === '', `[${theme}] the box is cleared after a save`);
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
