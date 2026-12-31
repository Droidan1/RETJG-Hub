// Inventory Receiver's quantity check, in a real browser, with the REAL worker answering (2026-12-22, BOL 7930).
//
// 🔑 The page's truck-* calls go to worker.js over a real SQLite, not to mocks, so what the page draws is what the
// worker says: a mock written beside the page would agree with the page. Everything else the app asks for at boot is
// answered here with an empty body, and nothing reaches the live API.
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null
//   PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/browser-receiver-quantity.mjs [folder for screenshots]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx as wctx, req } from './lib/worker-harness.mjs';
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.error('This check needs playwright-core:  npm install --no-save playwright-core'); process.exit(2); }

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.join(repo, 'dist');
const shots = process.argv[2] || null;
const worker = await loadWorker(repo);
let failures = 0, n = 0;
const check = (c, m) => { n++; if (!c) { failures++; console.log('  FAIL ' + m); } };

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;

const tag = (k) => ({ barcode: `PRM-10780-${k}`, item_no: '50202', pallet_name: 'PALLET TEST GOODS', sup_ref: null, po: '5267',
  units: 1, created_by_tag: 'Sam Builder', truck_no: '10780' });
let reader = {};
globalThis.fetch = async (u) => new Response(JSON.stringify(String(u).includes('anthropic')
  ? { content: [{ type: 'text', text: JSON.stringify(reader) }] } : { id: 're_1' }), { status: 200 });

const lum = c => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// An element's text colour, and every background painted under it blended down to an opaque one.
const painted = (page, sel) => page.evaluate((sel) => {
  const e = document.querySelector(sel); if (!e) return null;
  const px = s => { const m = (s.match(/[\d.]+/g) || []).map(Number); return [m[0] || 0, m[1] || 0, m[2] || 0, m[3] === undefined ? (m.length ? 1 : 0) : m[3]]; };
  const stack = []; for (let x = e; x; x = x.parentElement) { const c = px(getComputedStyle(x).backgroundColor); stack.push(c); if (c[3] === 1) break; }
  let bg = stack.pop().slice(0, 3); while (stack.length) { const c = stack.pop(); bg = bg.map((v, i) => c[i] * c[3] + v * (1 - c[3])); }
  const f = px(getComputedStyle(e).color);
  return { fg: [0, 1, 2].map(i => f[i] * f[3] + bg[i] * (1 - f[3])), bg };
}, sel);

const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium' });
async function run(scheme, width) {
  const at = `[${scheme} ${width}]`;
  const { db, env } = makeEnv(repo);
  for (const f of ['migration-065.sql', 'migration-118.sql']) db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
  db.exec(`CREATE TABLE IF NOT EXISTS lookup_log (id INTEGER PRIMARY KEY, manifest_id INTEGER, line_id INTEGER, provider TEXT, detail TEXT,
    credits INTEGER, ok INTEGER, status INTEGER, ms INTEGER, at TEXT)`);
  applyMigrationAlters(db, repo);
  env.ANTHROPIC_API_KEY = 'x';
  db.exec("UPDATE users SET name = 'Morgan Manager' WHERE id = 'u-mgr1'");
  const now = new Date().toISOString();
  db.prepare("INSERT INTO trucks (store, bol_no, ship_from, pallet_count, opened_by, opened_at) VALUES ('BL1','7930','RM1',10,'x',?)").run(now);
  const ins = db.prepare("INSERT INTO truck_pallets (truck_id, store, barcode, item_no, pallet_name, po, units, created_by_tag, truck_no, logged_by, logged_at) VALUES (1,'BL1',?,'50202','PALLET TEST GOODS','5267',1,'Sam Builder','10780','x',?)");
  for (const k of [1, 2, 3, 4, 6, 7, 8, 9, 10]) ins.run(`PRM-10780-${k}`, now);

  const cx = await b.newContext({ colorScheme: scheme, viewport: { width, height: 900 }, hasTouch: width < 768 });
  const page = await cx.newPage(), errs = [], live = [], sent = [];
  page.on('pageerror', e => errs.push(String(e)));
  await cx.route('https://api.retjghub.com/**', r => { live.push(r.request().url()); return r.abort(); });
  await page.exposeFunction('__worker', async (url, method, body) => {
    const u = new URL(url);
    if (body) sent.push({ action: u.searchParams.get('action'), body: JSON.parse(body) });
    const r = await worker.fetch(req(u.pathname + u.search, { user: 'u-mgr1', method, body: body ? JSON.parse(body) : undefined }), env, wctx);
    return { status: r.status, body: await r.text() };
  });
  await page.addInitScript((dark) => {
    try { localStorage.setItem('darkMode', String(dark)); } catch {}
    const real = window.fetch, J = (x, status = 200) => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
    window.fetch = async (u, o) => {
      const s = String(u && u.url ? u.url : u);
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'm@example.com', name: 'Morgan Manager', role: 'manager', stores: ['BL1'], pages: {}, businesses: ['bl'] });
      if (/[?&]action=truck-/.test(s)) { const r = await window.__worker(s, (o && o.method) || 'GET', (o && o.body) || null); return J(r.body, r.status); }
      if (/[?&]history_d1=true/.test(s)) return J({});
      if (/[?&]store=[^&]+&since=/.test(s)) return J({ aggregate: { total: 0, retail: 0, bin: 0, avgCart: 0, avgItems: 0, orderCount: 0, avgTxnSec: 0, avgASP: 0 }, channels: null });
      if (s.startsWith('https://api.retjghub.com/')) return J({ ok: true });
      return real(u, o);
    };
  }, scheme === 'dark');
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.navigateToPage && window.irLoadCurrent);
  await page.waitForTimeout(700);
  await page.evaluate((dark) => {
    const lp = document.getElementById('login-page'); if (lp) lp.style.display = 'none';
    document.getElementById('app').style.display = 'flex';
    document.documentElement.classList.toggle('dark', dark);
    window.navigateToPage('inventory-receiver');
  }, scheme === 'dark');
  await page.waitForFunction(() => document.querySelectorAll('#ir-pallets tbody tr').length === 9);

  const text = (s) => page.evaluate(q => (document.querySelector(q)?.innerText || '').replace(/\s+/g, ' ').trim(), s);
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${scheme}-${width}-${name}.png`) }); };
  const readable = async (sel, what) => {
    const p = await painted(page, sel), r = p ? ratio(p.fg, p.bg) : 0;
    check(r >= 4.5, `${at} ${what} is ${r.toFixed(2)}:1, needs 4.5:1`);
  };
  const noSideScroll = async (sel, what) => check(await page.evaluate(q => { const e = document.querySelector(q); return e.scrollWidth <= e.clientWidth + 1; }, sel), `${at} ${what} does not scroll sideways`);
  const scan = async (fields) => {
    reader = fields;
    await page.setInputFiles('#ir-photo', path.join(root, 'icon-192.png'));
    await page.waitForSelector('#ir-modal', { state: 'visible' });
    await page.waitForFunction(() => document.getElementById('ir-reading').hidden);
  };

  // A clean tag asks nothing.
  await page.evaluate(() => window.irBeginPallet && (document.getElementById('ir-photo').click = () => {}));
  await page.evaluate(() => window.irBeginPallet());
  await scan(tag(11));
  check(!(await page.isVisible('#ir-m-qty')), `${at} a clean tag shows no quantity box`);
  await page.click('#ir-m-submit');
  await page.waitForFunction(() => document.querySelectorAll('#ir-pallets tbody tr').length === 10);
  check(await text('#ir-status') === 'Pallet received.', `${at} ...and is received as before`);
  check(!('units_confirmed' in sent.at(-1).body), `${at} ...sending no answer to a question nobody was asked`);

  // The creased tag.
  await page.evaluate(() => window.irBeginPallet());
  await scan({ ...tag(5), po: null, units: 5267 });
  check(await page.isVisible('#ir-m-qty'), `${at} the creased tag opens with the quantity box`);
  const box = await text('#ir-m-qty-t');
  check(/5,267 is the PO \/ WO on 10 other pallets on this truck/.test(box) && /not counted/.test(box), `${at} it says why (${box})`);
  check(await text('#ir-m-qty-s') === 'The tag says 5,267 units' && !(await page.isChecked('#ir-m-qty-ok')), `${at} the tick is there, and empty`);
  check((await page.locator('#ir-m-qty-l').boundingBox()).height >= 44, `${at} the tick is a thumb's height`);
  check(await page.evaluate(() => { const q = document.getElementById('ir-m-qty').getBoundingClientRect(); return q.top >= 0 && q.bottom <= innerHeight; }), `${at} on screen without scrolling`);
  await readable('#ir-m-qty-t', 'the box'); await readable('#ir-m-qty-s', 'the tick'); await readable('#ir-f-units', 'the quantity field');
  await shot('1-popup');
  // It is about one number.
  await page.fill('#ir-f-units', '1');
  check(!(await page.isVisible('#ir-m-qty')), `${at} typing another number takes the box away`);
  await page.fill('#ir-f-units', '5,267');
  check(await page.isVisible('#ir-m-qty'), `${at} ...and the same number, comma or not, brings it back`);
  await page.click('#ir-m-submit');
  await page.waitForFunction(() => document.querySelectorAll('#ir-pallets tbody tr').length === 11);
  const last = sent.filter(x => x.action === 'truck-pallet-log').at(-1).body;
  check(last.units_confirmed === false && JSON.parse(last.scan_raw).units === 5267, `${at} it is sent as unconfirmed, with the reader's own words`);
  check(/5,267 units are not counted/.test(await text('#ir-status')), `${at} the page says the units are not counted (${await text('#ir-status')})`);
  check(await text('#ir-tile-pallets') === '11' && await text('#ir-tile-units') === '10', `${at} 11 pallets, 10 units`);
  check(await text('#ir-tile-units-s') === '5,267 more not confirmed', `${at} the rest beside it, not in it`);
  check(await page.locator('#ir-pallets tr.dup').count() === 1, `${at} its row is marked`);
  check(/units not counted/.test(await text('#ir-pallets tr.dup')) && /no PO/.test(await text('#ir-pallets tr.dup')), `${at} ...with both reasons`);
  await readable('#ir-pallets tr.dup .ir-badge', 'the row badge'); await readable('#ir-tile-units-s', 'the tile note');
  await noSideScroll('#ir-pallets', 'the pallet list');
  await page.evaluate(() => document.getElementById('ir-tile-units').scrollIntoView({ block: 'start' }));
  await shot('2-dock');

  // Truck Down says it first.
  await page.evaluate(() => { window.irAskDown(); });
  await page.waitForFunction(() => /are not confirmed/.test(document.body.innerText));
  check(/5,267 units on 1 pallet are not confirmed/.test(await page.evaluate(() => document.body.innerText)), `${at} Truck Down names it before the click`);
  await shot('3-down');
  await page.getByRole('button', { name: 'Truck Down', exact: true }).last().click();
  await page.waitForFunction(() => /Truck down/.test(document.getElementById('ir-status').innerText));
  check(/11 pallets, 10 units, 5,267 more not confirmed\./.test(await text('#ir-status')), `${at} and the result (${await text('#ir-status')})`);

  // Trucks: the list, then the read-back.
  await page.evaluate(() => window.irSetTab('trucks'));
  await page.waitForSelector('#ir-months .ir-row-btn');
  check(/10 units · 5,267 not confirmed/.test(await text('#ir-months .ir-mo-meta')), `${at} the month's total`);
  check(/\+5,267 not confirmed/.test(await text('#ir-months tbody')) && /1 to check/.test(await text('#ir-months tbody')), `${at} the truck's row`);
  await readable('#ir-months .ir-c-status .ir-badge', 'the truck badge');
  await noSideScroll('#ir-months', 'the truck list');
  await shot('4-trucks');
  await page.click('#ir-months .ir-row-btn');
  await page.waitForFunction(() => document.querySelectorAll('#ir-det-pallets tbody tr').length === 11);
  check(/11 pallets · 10 units · 5,267 more not confirmed/.test(await text('#ir-det-sub')), `${at} the read-back's line`);
  check(await text('#ir-det-history') === '', `${at} no changes yet, so no list of them`);

  // Confirm, then correct: both from the read-back, by a manager.
  await page.locator('#ir-det-pallets tr.dup .ir-row-btn').click();
  await page.waitForSelector('#ir-m-qty', { state: 'visible' });
  await page.click('#ir-m-qty-l');
  await page.click('#ir-m-submit');
  await page.waitForFunction(() => /5,277 units/.test(document.getElementById('ir-det-sub').innerText));
  check(/Quantity confirmed by Morgan Manager/.test(await text('#ir-det-history')), `${at} a tick counts it, and says who`);
  await page.evaluate(() => { const r = [...document.querySelectorAll('#ir-det-pallets tr')].find(x => /10780-5\b/.test(x.innerText)); r.querySelector('.ir-row-btn').click(); });
  await page.waitForSelector('#ir-m-qty', { state: 'visible' });
  check(await page.isChecked('#ir-m-qty-ok') && /confirmed by Morgan Manager/.test(await text('#ir-m-qty-t')), `${at} opened again, it shows as confirmed and by whom`);
  await page.fill('#ir-f-po', '5267'); await page.fill('#ir-f-units', '1');
  await page.click('#ir-m-submit');
  await page.waitForFunction(() => /· 11 units ·/.test(document.getElementById('ir-det-sub').innerText));
  const hist = await text('#ir-det-history');
  check(/PRM-10780-5 Corrected by Morgan Manager/.test(hist) && /PO \/ WO: — → 5267/.test(hist) && /# of Units: 5,267 → 1/.test(hist), `${at} the correction is listed, old → new (${hist.slice(0, 160)})`);
  await readable('#ir-det-history .ir-hist span', 'the history line');
  await noSideScroll('#ir-det .ir-panel', 'the read-back');
  await page.evaluate(() => document.getElementById('ir-det-history').scrollIntoView({ block: 'end' }));
  await shot('5-history');

  check(!errs.length, `${at} no page errors (${errs.join(' | ')})`);
  check(!live.length, `${at} nothing went to the live API (${live.slice(0, 3).join(' ')})`);
  await cx.close();
}
await Promise.all([run('light', 1180), run('dark', 1180)]);
await Promise.all([run('light', 390), run('dark', 390)]);
await run('light', 320);
await b.close(); srv.close();
console.log(`${n - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
