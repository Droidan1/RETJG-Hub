// The Supply Request page for a superuser (Orders, Mark ordered, Budget, Reports), in a REAL BROWSER
// with the REAL worker.js answering behind it over sqlite: what is clicked is what is stored.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately: it needs playwright-core and a Chromium. Run it by hand
// after a change to that page:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/browser-supply-orders.mjs
//
// It checks: an order the email could not place waits at the top and is settled by picking a budget; a
// Sam's Club order takes one form; a request is marked ordered with an order already in the Hub or a typed
// one, and the store is told once; removing an order can be undone; an earlier month's budget carries
// forward and says so; an admin or superuser deletes one request or many, only ones on screen, and a manager
// none; text from an email stays text; every visible word clears 4.5:1 in light and dark;
// and nothing is wider than a phone.
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadWorker, makeEnv, req } from './lib/worker-harness.mjs';
import { blockLiveApi } from './lib/no-live-api.mjs';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/: run bash scripts/build.sh first.'); process.exit(2); }
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url.split('?')[0] === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`, SHOTS = process.env.SHOTS_DIR || null;
const results = [], check = (c, m) => results.push([!!c, m]);
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : `  (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);

// ── The real worker behind the page ────────────────────────────────────────
const say = console.log; console.log = () => {};
const worker = await loadWorker(repo), mails = [];
globalThis.fetch = async (u, o = {}) => {
  if (String(u) !== 'https://api.resend.com/emails') throw new Error('outbound fetch blocked: ' + u);
  mails.push(JSON.parse(o.body)); return new Response('{"id":"e"}');
};
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()), [Y, M] = today.split('-').map(Number);
const prev = M === 1 ? [Y - 1, 12] : [Y, M - 1], EVIL = `"><img src=x onerror="window.__xss=1">Labels`;
function seed(more = 0) {
  const { db, env } = makeEnv(repo);
  env.RESEND_API_KEY = 're_test';
  db.exec('DROP TABLE IF EXISTS supply_requests');
  for (const n of ['011', '119']) db.exec(fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8'));
  const now = new Date().toISOString();
  const request = (id, store, name, status = 'pending') => {
    db.prepare(`INSERT INTO supply_requests (id,user_id,user_email,store,status,submitted_at,updated_at) VALUES (?,'u-mgr1','howardbrian260@gmail.com',?,?,?,?)`).run(id, store, status, now, now);
    db.prepare(`INSERT INTO supply_request_items (id,request_id,category,item_name,quantity,unit) VALUES (?,?,'Office',?,3,?)`).run('i' + id, id, name, EVIL);   // a unit stored before the worker checked it
  };
  request('a'.repeat(32), 'BL1', 'Square labels'); request('b'.repeat(32), 'BL1', 'Trash bags'); request('c'.repeat(32), 'BL2', 'Mop heads');
  for (let i = 0; i < more; i++) request(`e${String(i).padStart(2, '0')}`.padEnd(32, '0'), 'BL4', `Gloves ${i}`, 'ordered');
  const order = (id, no, line, total, name, review = null) => db.prepare(`INSERT INTO supply_orders (id,vendor,order_number,line,po,ordered_on,total,items_json,review,email_id,created_by,created_at,updated_by,updated_at)
    VALUES (?,'Amazon',?,?,'99999-100-12',?,?,?,?,'m1','email',?,'email',?)`).run(id, no, line, today, total, JSON.stringify([{ name, qty: 1 }]), review, now, now);
  order('amz00001', '111-0000001-0000001', 'BL1', 31.5, EVIL); order('amz00002', '111-0000002-0000002', null, 20, 'Tape guns', 'No store on the order: PO 99999-100-12');
  for (const [s, b] of [['BL1', 100], ['BL2', 700]]) db.prepare('INSERT INTO supply_budgets (store,year,month,budget) VALUES (?,?,?,?)').run(s, ...prev, b);
  return { db, env };
}
const waits = [], ctxW = { waitUntil: (p) => waits.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };

const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium' });
async function open({ dark = false, width = 1280, height = 900, user = 'u-su', role = 'superuser', more = 0 } = {}) {
  const w = seed(more), ctx = await b.newContext({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500, serviceWorkers: 'block' });
  const hits = await blockLiveApi(ctx), page = await ctx.newPage(), errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.exposeFunction('__worker', async (qs, method, body) => {
    const r = await worker.fetch(req('/' + qs, { user, method, body: body ? JSON.parse(body) : undefined }), w.env, ctxW);
    return { status: r.status, text: await r.text() };
  });
  await page.addInitScript(([dark, role]) => {
    try { localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1'); localStorage.setItem('darkMode', String(dark)); } catch (e) {}
    const real = window.fetch;
    window.fetch = async (u, o = {}) => {
      const s = String(u && u.url ? u.url : u);
      if (!s.startsWith('https://api.retjghub.com/')) return real(u, o);
      const url = new URL(s), action = url.searchParams.get('action') || '';
      if (action === 'auth-me') { window.__authed = true; return new Response(JSON.stringify({ authenticated: true, email: 'bhoward@bargainlane.com', name: 'Sam U', role, stores: role === 'manager' ? ['BL1'] : null, pages: {}, businesses: ['bl'] }), { headers: { 'content-type': 'application/json' } }); }
      if (!action.startsWith('supply-')) return window.__apiRest(s);
      if (window.__refuse && o.method === 'DELETE') return new Response('{"error":"The server is busy"}', { status: 500 });
      const r = await window.__worker(url.search, o.method || 'GET', o.body || null);
      return new Response(r.text, { status: r.status, headers: { 'content-type': 'application/json' } });
    };
  }, [dark, role]);
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__authed && typeof window.initSRPage === 'function', null, { timeout: 10000 });
  await page.waitForTimeout(700);
  await page.evaluate(() => navigateToPage('supply-request'));
  if (role !== 'superuser') await page.evaluate(() => srSwitchTab('history'));
  await page.waitForSelector(role === 'superuser' ? '#sr-all-list [onclick^="srToggleSuperDetail"]' : '#sr-requests-list [onclick^="srToggleDetail"]', { timeout: 6000 });
  return { ...w, ctx, page, errs, hits };
}
// Every visible word on the page against what is painted behind it.
const dim = (page) => page.evaluate(() => {
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, z) => a.slice(0, 3).map((v, i) => v * a[3] + z[i] * (1 - a[3]));
  const lum = (c) => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const bad = new Set(); let n = 0;
  for (const e of document.querySelectorAll('#page-supply-request *')) {
    const text = [...e.childNodes].filter(t => t.nodeType === 3).map(t => t.textContent.trim()).join('') || (/^(INPUT|SELECT)$/.test(e.tagName) && e.type !== 'checkbox' && e.value) || '';
    if (!text || e.tagName === 'OPTION' || e.disabled || !e.offsetParent || e.closest('.sr-only')) continue;
    const stack = []; for (let x = e; x; x = x.parentElement) stack.push(rgba(getComputedStyle(x).backgroundColor));
    const back = stack.reverse().reduce((z, c) => over(c, z), document.documentElement.classList.contains('dark') ? [10, 15, 26] : [255, 255, 255]);
    const l = [lum(over(rgba(getComputedStyle(e).color), back)), lum(back)].sort((p, q) => q - p), r = (l[0] + 0.05) / (l[1] + 0.05);
    n++; if (r < 4.5) bad.add(`${text.slice(0, 30)} ${r.toFixed(2)}`);
  }
  return { n, bad: [...bad] };
});
const wide = (page) => page.evaluate(() => document.querySelector('#page-supply-request').scrollWidth - document.querySelector('#page-supply-request').clientWidth);
const text = (page, sel) => page.$eval(sel, e => e.innerText);
const tab = async (page, t, wait) => { await page.click(`#sr-tab-btn-${t}`); await page.waitForFunction(([s, w]) => document.querySelector(s)?.innerText.includes(w), wait, { timeout: 5000 }); };
const until = (page, sel, w) => page.waitForFunction(([s, w]) => document.querySelector(s)?.innerText.includes(w), [sel, w], { timeout: 5000 });
// ONLY='dark phone' runs the parts whose name matches, so several can run side by side.
const only = new RegExp(process.env.ONLY || '.');
async function section(name, fn) { if (!only.test(name)) return; try { await fn(); } catch (e) { check(false, `${name}: ${String(e.message).split('\n')[0]}`); } }

for (const [name, o] of [['light', {}], ['dark', { dark: true }], ['phone', { width: 390, height: 844 }], ['dark phone', { width: 390, height: 844, dark: true }]]) await section(name, async () => {
  const { db, page, errs, hits, ctx } = await open(o), R = 'a'.repeat(32);
  const look = async (where) => { await page.waitForTimeout(250); const c = await dim(page); check(c.n > 5 && !c.bad.length, `${name}: ${where}: every word clears 4.5:1 (${c.n} read; ${c.bad.slice(0, 6).join(' | ')})`);
    eq(await page.$$eval('#sr-tab-bar button', b => new Set(b.map(x => x.offsetTop)).size), 1, `${name}: ${where}: the tabs fit on one line`);
    check(await wide(page) <= 0, `${name}: ${where}: nothing is wider than the screen (${await wide(page)}px over)`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `supply-${name}-${where}.png`.replace(/ /g, '-')), fullPage: true }); };
  const mails0 = mails.length, spent = (l) => db.prepare('SELECT ROUND(SUM(total-refunded),2) s FROM supply_orders WHERE line=? AND removed_at IS NULL').get(l).s;

  // The list says what was asked for, and the tab says an order is waiting.
  check(/Square labels ×3/.test(await text(page, '#sr-all-list')), `${name}: the list names the items`);
  await until(page, '#sr-tab-btn-orders', '1');
  // Mark a request ordered with the Amazon order that is already in.
  await page.click(`[onclick="srToggleSuperDetail('${R}')"]`);
  await page.waitForFunction((id) => document.getElementById('sr-mo-pick-' + id)?.options.length === 3, R, { timeout: 5000 });
  await look('request');
  await page.selectOption(`#sr-mo-pick-${R}`, 'amz00001'); await page.fill(`#sr-mo-msg-${R}`, 'Arrives Friday'); await page.click(`#sr-mo-btn-${R}`);
  await until(page, `#sr-sdetail-${R}`, '#111-0000001-0000001'); await Promise.all(waits);
  eq([db.prepare('SELECT status s FROM supply_requests WHERE id=?').get(R).s, spent('BL1'), mails.length - mails0, /Arrives Friday/.test(mails.at(-1)?.html)], ['ordered', 31.5, 1, true], `${name}: picking the order marks the request ordered, counts it once and tells the store once`);
  check(/\$31\.50 in the Coliseum budget/.test(await text(page, `#sr-sdetail-${R}`)), `${name}: and the request stays open, showing the order`);

  // Another one, typed: Sam's Club.
  const R2 = 'c'.repeat(32);
  await page.click(`[onclick="srToggleSuperDetail('${R2}')"]`);
  await page.waitForFunction((id) => document.getElementById('sr-mo-pick-' + id)?.value === 'new', R2, { timeout: 5000 });
  await page.click(`#sr-mo-btn-${R2}`); check(/Say where/.test(await text(page, `#sr-mo-err-${R2}`)), `${name}: an empty order is not saved`);
  await page.fill(`#sr-mo-vendor-${R2}`, 'sams club'); await page.fill(`#sr-mo-total-${R2}`, '18.25'); await page.click(`#sr-mo-btn-${R2}`);
  await until(page, `#sr-sdetail-${R2}`, "Sam's Club"); eq(spent('BL2'), 18.25, `${name}: a typed order counts in that store's budget`);

  // Orders: settle the one that needs a look.
  await tab(page, 'orders', ['#sr-pane-orders', 'Needs a look']);
  check(/No store on the order/.test(await text(page, '#sr-pane-orders')) && /2 orders · \$49\.75/.test(await text(page, '#sr-pane-orders')), `${name}: the waiting order is on top, and is in no budget`);
  await page.click('#sr-o-btn-amz00002'); await look('orders');
  await page.click('#sr-o-save-amz00002'); check(/Pick a budget/.test(await text(page, '#sr-o-err-amz00002')), `${name}: it cannot be saved without a budget`);
  check(await page.$eval('#sr-o-num-amz00002', e => e.disabled), `${name}: Amazon's order number is fixed`);
  await page.selectOption('#sr-o-line-amz00002', 'WHATNOT');
  // A refund email lands while the form is open: saving must not wipe it.
  db.exec("UPDATE supply_orders SET refunded = 5, updated_at = 'later' WHERE id = 'amz00002'");
  await page.click('#sr-o-save-amz00002'); await page.getByText('changed after you opened it').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'OK', exact: true }).last().click(); await page.waitForTimeout(400);
  eq(db.prepare("SELECT refunded r, line l FROM supply_orders WHERE id='amz00002'").get(), { r: 5, l: null }, `${name}: an order that changed while it was open is not saved over`);
  db.exec("UPDATE supply_orders SET refunded = 0 WHERE id = 'amz00002'"); await page.evaluate(() => srSwitchTab('orders')); await page.waitForTimeout(400);
  if (await page.$eval('#sr-o-form-amz00002', e => e.classList.contains('hidden'))) await page.click('#sr-o-btn-amz00002');
  await page.selectOption('#sr-o-line-amz00002', 'WHATNOT'); await page.click('#sr-o-save-amz00002');
  await page.waitForFunction(() => !/Needs a look/.test(document.querySelector('#sr-pane-orders').innerText), null, { timeout: 5000 });
  eq([spent('WHATNOT'), db.prepare("SELECT review r, items_json i FROM supply_orders WHERE id='amz00002'").get()], [20, { r: null, i: '[{"name":"Tape guns","qty":1}]' }], `${name}: it now counts for Whatnot, with Amazon's item list untouched`);
  check(!/\d/.test(await text(page, '#sr-tab-btn-orders')), `${name}: and the tab's count is gone`);

  // Add one for a store, filling its open request; remove it; undo.
  await page.click('#sr-o-btn-new'); await page.fill('#sr-o-vendor-new', "Sam's Club"); await page.selectOption('#sr-o-line-new', 'BL1'); await page.fill('#sr-o-total-new', '40'); await page.fill('#sr-o-what-new', 'Trash bags & liners');
  check(/Trash bags ×3/.test(await text(page, '#sr-o-reqs-new')) && !/Mop/.test(await text(page, '#sr-o-reqs-new')), `${name}: it offers that store's open requests only`);
  await look('add-order');
  await page.check('#sr-o-reqs-new input[type=checkbox]'); await page.click('#sr-o-save-new'); await until(page, '#sr-pane-orders', 'Trash bags & liners');
  const mine = db.prepare("SELECT id FROM supply_orders WHERE total=40").get().id;
  eq([spent('BL1'), db.prepare('SELECT status s FROM supply_requests WHERE id=?').get('b'.repeat(32)).s], [71.5, 'ordered'], `${name}: added, and its request is ordered`);
  await page.click(`#sr-o-btn-${mine}`); await page.click(`#sr-o-form-${mine} [onclick^="srOrderRemove"]`); await until(page, '#sr-pane-orders', 'Removed:'); const gone = spent('BL1');
  await page.click('[onclick="srOrderUndo()"]'); await page.waitForFunction(() => !/Removed:/.test(document.querySelector('#sr-pane-orders').innerText), null, { timeout: 5000 });
  eq([gone, spent('BL1')], [31.5, 71.5], `${name}: removing it takes it out of the budget, and Undo puts it back`);

  // Budget: last month's amount holds, and says where it is from; a new one is this month's own.
  await tab(page, 'budget', ['#sr-pane-budget-mgmt', 'Whatnot']); await look('budget');
  const was = new Date(prev[0], prev[1] - 1, 1).toLocaleString('en-US', { month: 'long' });
  eq([await text(page, '#sr-bud-msg-BL1'), await page.$eval('#sr-bud-BL1', e => [e.value, e.placeholder])], [`Same as ${was} ${prev[0]}`, ['', '100']], `${name}: a carried-over amount says which month it is from`);
  check(/\$28\.50\s+left/.test(await text(page, '#sr-pane-budget-mgmt')) && !/Holland/.test(await text(page, '#sr-pane-budget-mgmt')), `${name}: what is left counts the orders; closed Holland is not listed`);
  await page.fill('#sr-bud-WHATNOT', '250'); await page.click('#sr-bud-btn-WHATNOT'); await until(page, '#sr-pane-budget-mgmt', '$230.00 left');
  eq(db.prepare("SELECT year y, month m, budget b FROM supply_budgets WHERE store='WHATNOT'").all(), [{ y: Y, m: M, b: 250 }], `${name}: a Whatnot budget is saved for this month`);

  await tab(page, 'reports', ['#sr-pane-reports', 'Spending by month']); await look('reports');
  check(/\$109\.75/.test(await text(page, '#sr-pane-reports')) && /Whatnot/.test(await text(page, '#sr-pane-reports')), `${name}: Reports adds up the orders`);

  // Clean up no longer threatens the money.
  db.exec("UPDATE supply_requests SET submitted_at = '2026-01-05T12:00:00.000Z'");
  await tab(page, 'all', ['#sr-all-list', 'Square labels']); await page.click('#sr-purge-btn'); await until(page, '#sr-purge-panel', 'spending stay');
  await look('clean-up'); check(!/recorded spend/.test(await text(page, '#sr-purge-panel')), `${name}: Clean up says spending stays`);
  await page.click('#sr-purge-go'); await page.waitForTimeout(150); await page.getByRole('button', { name: /^Delete 3$/ }).last().click(); await page.waitForTimeout(400);
  eq([db.prepare('SELECT COUNT(*) n FROM supply_requests').get().n, spent('BL1')], [0, 71.5], `${name}: and it does`);

  eq(await page.evaluate(() => [window.__xss, document.querySelectorAll('#page-supply-request img').length]), [null, 0], `${name}: an item name from an email never becomes markup`);
  eq(errs, [], `${name}: no page errors`); eq(hits.length, 0, `${name}: nothing went to the live API`);
  await ctx.close();
});

// Deleting (Brian, 2026-12-23): a superuser in All Requests, an admin in My Requests, a manager nowhere.
for (const [name, o] of [['light', {}], ['dark', { dark: true }], ['phone', { width: 390, height: 844 }], ['dark phone', { width: 390, height: 844, dark: true }]])
  for (const [who, role, user, list] of [['superuser', 'superuser', 'u-su', '#sr-all-list'], ['admin', 'admin', 'u-admin', '#sr-requests-list']]) await section(`${name} ${who} delete`, async () => {
    const { db, page, errs, hits, ctx } = await open({ ...o, role, user, more: 30 }), n = `${name} ${who}`, [A, B, C] = ['a', 'b', 'c'].map(x => x.repeat(32));
    const left = () => db.prepare('SELECT COUNT(*) n FROM supply_requests').get().n, bar = () => text(page, '#sr-pick-bar'), dlg = () => page.locator('[role=dialog]').last();
    const row = (id) => page.locator(`[onclick="srPickRow('${id}')"]`), spent = () => db.prepare('SELECT SUM(total) s FROM supply_orders WHERE removed_at IS NULL').get().s, was = spent();
    const look = async (where) => { await page.waitForTimeout(250); const c = await dim(page); check(c.n > 5 && !c.bad.length, `${n}: ${where}: every word clears 4.5:1 (${c.bad.slice(0, 6).join(' | ')})`); check(await wide(page) <= 0, `${n}: ${where}: nothing is wider than the screen`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `delete-${n}-${where}.png`.replace(/ /g, '-')) }); };
    // One, from its own details.
    await page.click(`[onclick$="Detail('${C}')"]`); await page.click(`#sr-del-${C}`);
    check(/South Bend: Mop heads ×3/.test(await dlg().innerText()) && /isn't ordered yet/.test(await dlg().innerText()) && /can't be undone/.test(await dlg().innerText()), `${n}: it names the request and says it is not ordered yet and cannot be undone`);
    await page.keyboard.press('Enter'); await page.waitForTimeout(150); eq(left(), 33, `${n}: Enter alone does not delete`);
    await page.click(`#sr-del-${C}`); await dlg().getByRole('button', { name: 'Delete', exact: true }).click(); await page.waitForFunction((s) => document.querySelector(s) && !/Mop heads|Loading/.test(document.querySelector(s).innerText), list, { timeout: 5000 });
    eq([left(), db.prepare('SELECT COUNT(*) n FROM supply_requests WHERE id=?').get(C).n], [32, 0], `${n}: one request is deleted`);
    // Many. The whole row is the target, and so is its box.
    await page.click('#sr-pick-btn'); eq([await page.$eval('#sr-pick-n', e => e.textContent), await page.$eval('#sr-pick-go', e => e.disabled)], ['Select all 32', true], `${n}: Select starts with nothing picked`);
    await row(A).click(); await page.click(`#sr-pick-${B}`); check(/2 selected/.test(await bar()) && await page.isChecked(`#sr-pick-${A}`) && await page.isChecked(`#sr-pick-${B}`), `${n}: a tap on the row or on its box picks it once`);
    await page.click(`#sr-pick-${B}`); check(/1 selected/.test(await bar()) && !await page.isChecked(`#sr-pick-${B}`), `${n}: and again unpicks it`); await row(B).click();
    await page.focus(`#sr-pick-${B}`); await page.keyboard.press('Space'); check(/1 selected/.test(await bar()), `${n}: the keyboard works too`); await page.keyboard.press('Space');
    await look('picking');
    await page.evaluate(() => document.querySelector('#page-supply-request [id^="sr-pick-e29"]').scrollIntoView({ block: 'center' })); await page.waitForTimeout(200);
    const at = await page.evaluate(() => { const r = document.getElementById('sr-pick-bar').getBoundingClientRect(), h = document.getElementById('page-supply-request').firstElementChild.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return [Math.abs(r.top - h.bottom) < 1.5, r.bottom < innerHeight, !!e?.closest('#sr-pick-bar')]; });
    eq(at, [true, true, true], `${n}: the bar stays in view, against the header, down a long list`); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `delete-${n}-scrolled.png`.replace(/ /g, '-')) });
    // A list that no longer shows a picked row drops it: only what is on screen can go.
    const filter = async (v) => { if (role === 'superuser') await page.selectOption('#sr-f-status', v); else await page.click(`[onclick="srSetFilter('${v}')"]`); await page.waitForTimeout(400); };
    await row('e00'.padEnd(32, '0')).click(); check(/3 selected/.test(await bar()), `${n}: three picked`); await filter('pending'); check(/2 selected/.test(await bar()), `${n}: a filter that hides a picked request unpicks it`);
    await filter('on_hold'); eq(await page.$$eval('#sr-pick-bar', e => e.length), 0, `${n}: an empty list has nothing to delete`); await filter('all'); check(/Select all 32/.test(await bar()), `${n}: and nothing is picked when it comes back`);
    // The worker says no: the reason is shown, nothing is lost, the pick is kept.
    await row(A).click(); await row(B).click(); await page.evaluate(() => { window.__refuse = true; });
    await page.click('#sr-pick-go'); check(/Delete 2 requests\?/.test(await dlg().innerText()) && /None are ordered yet/.test(await dlg().innerText()), `${n}: it asks, with the count`); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `delete-${n}-asks.png`.replace(/ /g, '-')) });
    await dlg().getByRole('button', { name: 'Delete 2' }).click(); await page.getByText('The server is busy').waitFor({ timeout: 5000 }); await dlg().getByRole('button', { name: 'OK', exact: true }).click(); await page.waitForTimeout(400);
    check(left() === 32 && /2 selected/.test(await bar()), `${n}: a refusal says why and keeps the pick`);
    await page.evaluate(() => { window.__refuse = false; }); await page.click('#sr-pick-go'); await dlg().getByRole('button', { name: 'Delete 2' }).click(); await page.waitForSelector('#sr-pick-btn', { timeout: 5000 });
    eq([left(), db.prepare("SELECT COUNT(*) n FROM supply_requests WHERE id NOT LIKE 'e%'").get().n, spent()], [30, 0, was], `${n}: the two picked are gone, the rest and the spending stay`);
    await page.click('#sr-pick-btn'); await page.check('#sr-pick-all'); check(/30 selected/.test(await bar()), `${n}: Select all takes every row on screen`);
    await page.click('#sr-pick-go'); check(/and 24 more/.test(await dlg().innerText()) && !/ordered yet/.test(await dlg().innerText()), `${n}: a long list is cut short, with no warning when all are ordered`);
    await dlg().getByRole('button', { name: 'Cancel' }).click(); await page.locator('#sr-pick-bar button', { hasText: 'Cancel' }).click();
    eq([left(), await page.$$eval('[id^="sr-pick-"]', e => e.map(x => x.id))], [30, ['sr-pick-btn']], `${n}: Cancel leaves everything`);
    await page.click(`${list} [onclick*="Detail("]`); await page.waitForSelector('[id^="sr-del-"]', { timeout: 5000 }); check(true, `${n}: and rows open again`);
    eq([errs, hits.length], [[], 0], `${n}: no page errors, nothing to the live API`); await ctx.close();
  });
await section('manager', async () => {
  const { page, ctx } = await open({ role: 'manager', user: 'u-mgr1' });
  await page.click(`[onclick="srToggleDetail('${'a'.repeat(32)}')"]`); await page.waitForSelector('[id^="sr-cmt-"]', { timeout: 5000 });
  eq(await page.$$eval('#sr-pick-btn, [id^="sr-del-"]', e => e.length), 0, 'a manager is offered no delete'); await ctx.close();
});

await b.close(); srv.close();
const bad = results.filter(r => !r[0]);
if (process.env.VERBOSE) for (const [okk, m] of results) if (okk) say('  ok   ' + m);
for (const [, m] of bad) say('  FAIL ' + m);
say(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
