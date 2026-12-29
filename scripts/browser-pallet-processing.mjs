// Pallet Processing, in a real browser, with the REAL worker answering (2026-12-29).
//
// 🔑 The page's pallet-* calls go to worker.js over a real SQLite, not to mocks, so what the page draws is what the
// worker says. Everything else the app asks for at boot is answered with an empty body; nothing reaches the live API.
// Phone and desktop, light and dark, as a manager, an admin, an executive and an associate. Every name is made up.
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null
//   PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/browser-pallet-processing.mjs [folder for screenshots]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx as wctx, req } from './lib/worker-harness.mjs';
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { console.error('This check needs playwright-core:  npm install --no-save playwright-core'); process.exit(2); }

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.join(repo, 'dist');
const shots = process.argv[2] || null;
const worker = await loadWorker(repo);
let failures = 0, n = 0;
const check = (c, m) => { n++; if (!c) { failures++; console.log('  FAIL ' + m); } };
const is = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/`;

let reader = {}, readerOk = true;
globalThis.fetch = async () => readerOk ? new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(reader) }] }), { status: 200 }) : new Response('busy', { status: 529 });

const lum = c => { const f = c.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// Every visible piece of text on the page: its colour, its size, and what is painted under it (a flat gradient counts as a wash).
const everyText = (page) => page.evaluate(() => {
  const px = s => { const m = (String(s).match(/[\d.]+/g) || []).map(Number); return [m[0] || 0, m[1] || 0, m[2] || 0, m[3] === undefined ? (m.length ? 1 : 0) : m[3]]; };
  const out = [], seen = new Set(), top = document.querySelector('#pp-ov .pp-dlg') || document.getElementById('page-pallet-processing');
  const w = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
  const add = (e, t) => {
    if (seen.has(e) || !e.checkVisibility() || e.closest('style,select,:disabled')) return; seen.add(e);
    const s = getComputedStyle(e), stack = [];
    for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x); if (/gradient/.test(c.backgroundImage)) stack.push(px(c.backgroundImage.match(/rgba?\([^)]*\)/)[0])); const f = px(c.backgroundColor); stack.push(f); if (f[3] === 1) break; }
    let bg = stack.pop().slice(0, 3); while (stack.length) { const c = stack.pop(); bg = bg.map((v, i) => c[i] * c[3] + v * (1 - c[3])); }
    const f = px(s.color);
    out.push({ t: t.trim().slice(0, 40), fg: [0, 1, 2].map(i => f[i] * f[3] + bg[i] * (1 - f[3])), bg, size: parseFloat(s.fontSize), weight: +s.fontWeight, brand: /Lilita/i.test(s.fontFamily) });
  };
  while (w.nextNode()) if (w.currentNode.data.trim()) add(w.currentNode.parentElement, w.currentNode.data);
  for (const e of top.querySelectorAll('input[type=text],input:not([type]),textarea')) add(e, e.value || e.placeholder || 'field');
  return out;
});

const PEOPLE = {
  'u-mgr1': { email: 'm@example.com', name: 'Morgan', role: 'manager', stores: ['BL1'] },
  'u-mgr2': { email: 'm2@example.com', name: 'Riley', role: 'manager', stores: ['BL1', 'BL4'] },
  'u-admin': { email: 'a@example.com', name: 'Sam', role: 'admin', stores: [] },
  'u-exec': { email: 'e@example.com', name: 'Lee', role: 'executive', stores: ['BL1', 'BL4'] },
  'u-staff': { email: 'as@example.com', name: 'Dee', role: 'associate', associate: true, stores: ['BL1'], pages: { 'pallet-processing': 'edit' } },
};
function world() {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-123.sql'), 'utf8'));
  for (const [id, p] of Object.entries(PEOPLE)) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(p.name, id);
  db.prepare("UPDATE users SET pages = ?, pin_hash = 'x' WHERE id = 'u-staff'").run(JSON.stringify(PEOPLE['u-staff'].pages));
  db.exec(`UPDATE users SET stores = '["BL1","BL4"]' WHERE id = 'u-exec'; UPDATE user_grants SET units = '["BL1","BL4"]' WHERE user_id = 'u-exec'`);
  env.ANTHROPIC_API_KEY = 'x';
  const api = async (user, action, body, q = '') => (await worker.fetch(req(`/?action=${action}${q}`, { user, method: body ? 'POST' : 'GET', body }), env, wctx)).json();
  return { db, env, api };
}

const b = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium' });
async function open(w, user, { scheme = 'light', width = 390 } = {}) {
  const at = `[${user} ${scheme} ${width}]`, who = PEOPLE[user];
  const cx = await b.newContext({ colorScheme: scheme, viewport: { width, height: 844 }, hasTouch: width < 768, isMobile: width < 768, serviceWorkers: 'block', acceptDownloads: true, timezoneId: 'America/New_York' });
  const page = await cx.newPage(), errs = [], live = [], sent = [], net = { down: false, slow: 0 };
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errs.push(String(e)));
  await cx.route('https://api.retjghub.com/**', async r => {
    const u = new URL(r.request().url());
    if (u.searchParams.get('action') !== 'pallet-photo') { live.push(u.href); return r.abort(); }
    const p = await worker.fetch(req(u.pathname + u.search, { user }), w.env, wctx);
    return r.fulfill({ status: p.status, contentType: p.headers.get('content-type') || '', body: Buffer.from(await p.arrayBuffer()) });
  });
  await page.exposeFunction('__worker', async (url, method, body) => {
    const u = new URL(url);
    if (net.slow) await new Promise(r => setTimeout(r, net.slow));
    if (net.down) return null;
    if (net.hold && url.includes(net.hold)) await new Promise(r => { net.release = r; net.hold = ''; net.held = true; });
    if (body) sent.push({ action: u.searchParams.get('action'), body: JSON.parse(body) });
    const r = await worker.fetch(req(u.pathname + u.search, { user, method, body: body ? JSON.parse(body) : undefined }), w.env, wctx);
    const text = await r.text();
    if (net.late && url.includes(net.late)) { net.late = ''; await new Promise(r => { net.release = r; }); }   // answered then, read much later
    if (net.lose) { net.lose = false; return null; }              // saved, but the answer never arrives
    return { status: r.status, body: text };
  });
  await page.addInitScript(([dark, me]) => {
    try { localStorage.setItem('darkMode', String(dark)); localStorage.setItem('darkFlavor', 'dark'); } catch {}
    const real = window.fetch, J = (x, status = 200) => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
    window.fetch = async (u, o) => {
      const s = String(u && u.url ? u.url : u);
      if (s.includes('auth-me')) return J(me);
      if (/[?&]action=pallet-/.test(s)) { const r = await window.__worker(s, (o && o.method) || 'GET', (o && o.body) || null); if (!r) throw new TypeError('Failed to fetch'); return J(r.body, r.status); }
      if (/[?&]history_d1=true/.test(s)) return J({});
      if (/[?&]store=[^&]+&since=/.test(s)) return J({ aggregate: { total: 0, retail: 0, bin: 0, avgCart: 0, avgItems: 0, orderCount: 0, avgTxnSec: 0, avgASP: 0 }, channels: null });
      if (s.startsWith('https://api.retjghub.com/')) return J({ ok: true });
      return real(u, o);
    };
  }, [scheme === 'dark', { authenticated: true, pages: {}, businesses: who.role === 'admin' ? [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }] : ['bl'], ...who }]);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.navigateToPage && window.initPalletProcessing);
  await page.waitForTimeout(700);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  await page.evaluate(() => window.navigateToPage('pallet-processing'));
  await page.waitForSelector('#pp-tabs .pp-tab').catch(async e => { throw new Error(`${at} ${await page.evaluate(() => document.getElementById('pp-body').innerText || [...document.querySelectorAll('[id^=page-]')].filter(x => !x.classList.contains('hidden')).map(x => x.id).join())} ${errs.join(' | ')} ${e.message}`); });
  const h = {
    page, errs, sent, net, at,
    text: (s = '#pp-body') => page.evaluate(q => (document.querySelector(q)?.innerText || '').replace(/\s+/g, ' ').trim(), s),
    tap: (act, more = '') => page.click(`[data-pp="${act}"]${more}`),
    tabs: () => page.$$eval('#pp-tabs .pp-tab', t => t.map(x => x.firstChild.textContent)),
    saved: () => page.waitForFunction(() => document.getElementById('pp-saved').textContent === 'Saved'),
    qty: async (item, v) => { await page.fill(`[data-qty="${item}"]`, String(v)); },
    last: (a) => sent.filter(x => x.action === a).at(-1)?.body,
    toast: () => h.text('#pp-toast'),
    async look(name) {
      if (shots) await page.screenshot({ path: path.join(shots, `${name}-${scheme}-${width}.png`) });
      for (const x of await everyText(page)) {
        const r = ratio(x.fg, x.bg);
        check(r >= 4.5, `${at} ${name}: "${x.t}" is ${r.toFixed(2)}:1, needs 4.5:1`);
        check(x.size >= 11, `${at} ${name}: "${x.t}" is ${x.size}px, needs 11`);
        check(x.weight <= 600 || x.brand, `${at} ${name}: "${x.t}" is ${x.weight}, over 600`);
      }
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('main-scroll').scrollWidth <= document.getElementById('main-scroll').clientWidth + 1), `${at} ${name}: nothing scrolls sideways`);
      if (width < 768) {
        const small = await page.$$eval('#page-pallet-processing button, #page-pallet-processing select, #page-pallet-processing input:not([type=file])', es => es.filter(e => e.checkVisibility() && !e.matches('.pp-link,[type=radio],[type=checkbox],.pp-toast button')).map(e => [e.textContent.trim().slice(0, 20) || e.id, e.getBoundingClientRect().height]).filter(x => x[1] < 40));
        is(small, [], `${at} ${name}: everything to tap is a thumb's height`);
        is(await page.$$eval('#page-pallet-processing input:not([type=file]):not([type=radio]):not([type=checkbox]), #page-pallet-processing select, #page-pallet-processing textarea', es => es.filter(e => e.checkVisibility() && parseFloat(getComputedStyle(e).fontSize) < 16).length), 0, `${at} ${name}: no field small enough for iOS to zoom`);
      }
    },
    async done() { is(errs, [], `${at} no page errors`); is(live, [], `${at} nothing went to the live API`); await cx.close(); },
  };
  return h;
}
const section = async (name, fn) => { try { await fn(); } catch (e) { check(false, `${name}: stopped, ${String(e.message || e).split('\n').slice(0, 3).join(' ')} ${(String(e.stack).match(/browser-pallet-processing\.mjs:\d+/g) || []).join(' ')}`); } };
const TAG = 'P-120126-700001';
let ids = 0;
const newId = () => `other-${String(++ids).padStart(6, '0')}`;
// Another phone's writes, straight to the worker: it has seen what is on the server now.
const startOn = (w, user, body) => w.api(user, 'pallet-start', { store: 'BL1', type: '50202', units: 1, start_id: newId(), ...body });
const countOn = (w, user, id, item, units) => w.api(user, 'pallet-line', { id, item, units, save: newId(),
  was: w.db.prepare('SELECT save_id FROM pallet_lines WHERE pallet_id = ? AND item_no = ?').get(id, item)?.save_id ?? null });
const unitsOf = (w, id) => Object.fromEntries(w.db.prepare('SELECT item_no, units FROM pallet_lines WHERE pallet_id = ? ORDER BY item_no').all(id).map(l => [l.item_no, l.units]));
const finishOn = (w, user, id) => w.api(user, 'pallet-finish', { id, lines: unitsOf(w, id) });

// ── The store's side, then the office's, in both themes and both widths ────
const journey = (scheme, width) => section(`journey ${scheme} ${width}`, async () => {
  const w = world(), m = await open(w, 'u-mgr1', { scheme, width }), { page, at } = m;
  is(await m.tabs(), ['Process', 'Log'], `${at} a manager gets Process and Log`);
  check(!(await page.isVisible('#pp-store')), `${at} one store: nothing to pick`);
  check(width < 1024 || await page.isVisible('#nav-pallet-processing'), `${at} it is in the sidebar`);
  await m.look('start');

  // Scan: check what was read, then start.
  reader = { barcode: TAG, item_no: '50202', pallet_name: 'PALLET TJX', units: '1' }; readerOk = true;
  await page.evaluate(() => { document.getElementById('pp-file').click = () => {}; });
  await m.tap('scan');
  await page.setInputFiles('#pp-file', path.join(root, 'icon-192.png'));
  await page.waitForSelector('#pp-v-tag');
  is([await page.inputValue('#pp-v-tag'), await page.inputValue('#pp-v-type'), await page.inputValue('#pp-v-qty'), await m.text('#pp-v-name')], [TAG, '50202', '1', 'PALLET TJX'], `${at} the tag's fields are filled in to check`);
  check(!(await page.isVisible('#pp-v-tname')), `${at} a known type is not asked its name`);
  await m.look('check');
  await m.tap('start'); await page.waitForSelector('#pp-q');
  check(!!m.last('pallet-start').image_b64, `${at} the tag's photo goes with it`);

  // Count: the usual items, a search, plus and minus, and typing. Saved without a Save button.
  await m.tap('add', '[data-item="50251"]'); await page.keyboard.type('3'); await m.saved();
  await page.fill('#pp-q', 'kitchen'); await page.click('#pp-res [data-item="10390"]'); await page.keyboard.type('4');
  await m.tap('inc', '[data-item="10390"]'); await m.tap('inc', '[data-item="10390"]'); await m.tap('dec', '[data-item="10390"]'); await m.saved();
  is(await m.text('#pp-total'), '8 units', `${at} the total keeps up`);
  is((await w.api('u-mgr1', 'pallet-board')).pallets[0].lines.map(l => [l.item, l.units]), [['50251', 3], ['10390', 5]], `${at} 🔑 every count is on the server before Finish`);
  if (width < 1024) {
    const gap = await page.evaluate(() => { const f = document.getElementById('pp-foot').getBoundingClientRect(), nav = document.getElementById('bottom-nav').getBoundingClientRect(); return nav.top - f.bottom; });
    check(gap >= 0, `${at} the footer clears the phone's bar (${gap}px)`);
  }
  await m.look('count');
  // Leave and come back: still there.
  await m.tap('back'); await page.waitForSelector('[data-pp="open"]');
  check(/8 units/.test(await m.text()), `${at} it waits under In progress`);
  await m.tap('open'); is(await page.inputValue('[data-qty="10390"]'), '5', `${at} with its counts`);
  // Remove, and undo it.
  await m.tap('rm', '[data-item="10390"]'); await page.waitForSelector('[data-pp="undo"]');
  is(await m.text('#pp-total'), '3 units', `${at} an item can be removed`);
  await m.tap('undo'); await m.saved(); is(await m.text('#pp-total'), '8 units', `${at} and put back`);
  await m.tap('finish'); await page.waitForSelector('[data-pp="scan"]');
  check(/sent to the office: 8 units/.test(await m.toast()), `${at} finished: a tag that says 1 asks nothing`);

  // A seasonal pallet: its own list, and an item that is not on it.
  await m.tap('type'); await page.fill('#pp-v-tag', 'p-120126-700002'); await page.fill('#pp-v-type', '50430'); await page.fill('#pp-v-qty', '30');
  await m.tap('start'); await page.waitForSelector('[data-pp="off"]');
  is(await page.$$eval('[data-qty]', e => e.length), 15, `${at} SCG offers every seasonal item`);
  check(!(await page.$('#pp-q')), `${at} and no way to pick another by mistake`);
  await m.qty('10377', 20);
  await m.tap('off'); await page.fill('#pp-o-q', 'kitchen'); await m.look('notlisted'); await page.click('#pp-o-res [data-item="10390"]');
  await m.tap('offadd'); check(/Say what you found/.test(await m.text('#pp-err')), `${at} an item off the list needs a note`);
  await page.fill('#pp-o-note', 'Mugs at the bottom'); await m.tap('offadd');
  await m.tap('finish'); check(/How many .*KITCHEN/.test(await m.text('#pp-saved')), `${at} Finish asks for the missing count (${await m.text('#pp-saved')})`);
  await page.keyboard.type('4'); await m.saved();
  await m.look('seasonal');
  await m.tap('finish'); await page.waitForSelector('[name=pp-why]');
  check(/6 units short/.test(await m.text('#pp-ov')), `${at} six short of the tag: Finish asks what happened`);
  await m.look('short');
  await m.tap('shortok'); check(/Pick what happened/.test(await m.text('#pp-err')), `${at} an answer is needed`);
  await page.click('text=Damaged'); await page.fill('#pp-s-note', 'Six broken'); await m.tap('shortok'); await page.waitForSelector('[data-pp="scan"]');

  // The same tag again.
  await m.tap('type'); await page.fill('#pp-v-tag', TAG); await page.fill('#pp-v-type', '50202'); await page.fill('#pp-v-qty', '1'); await m.tap('start');
  await page.waitForSelector('#pp-err .pp-note'); const dup = await m.text('#pp-err');
  check(/Finished .* by Morgan/.test(dup) && /8 units/.test(dup), `${at} a tag done before says when, who and how many (${dup})`);
  await page.keyboard.press('Escape'); check(!(await page.$('.pp-dlg')), `${at} Escape closes a dialog`);

  // The office works in the log: what to take out and put in, a box to tick, and a question for the store.
  const o = await open(w, 'u-admin', { scheme, width }), row = (id) => o.page.evaluate(x => document.querySelector(`[data-pp="tick"][data-id="${x}"]`)?.closest('tr').innerText.replace(/\s+/g, ' ') || '', id);
  const box = (id) => `[data-pp="tick"][data-id="${id}"]`, idOf = (tag) => w.db.prepare('SELECT id FROM pallet_jobs WHERE tag = ?').get(tag).id, statusOf = (id) => w.db.prepare('SELECT status FROM pallet_jobs WHERE id = ?').get(id).status;
  const first = idOf(TAG), second = idOf('P-120126-700002');
  is(await o.tabs(), ['Log', 'Pallet types', 'Process'], `${at} the office opens on the Log, with no To adjust tab`);
  await o.page.waitForSelector(box(second));
  let t = await row(second);
  check(/SEASONAL - SCG 50430/.test(t) && /30 units on tag/.test(t) && /20 × SEASONAL - CHRISTMAS - GM 10377/.test(t) && /4 × HOME - KITCHEN 10390/.test(t), `${at} a row says what to take out and put in, by number (${t})`);
  check(/6 short: damaged/.test(t) && /Item not on list/.test(t) && /Mugs at the bottom/.test(t) && /Six broken/.test(t), `${at} and what to check`);
  is(await o.page.$eval('.pp-tab-n', e => e.textContent), '2', `${at} two waiting`);
  if (width >= 768) check(await o.page.evaluate(() => { const r = [...document.querySelectorAll('.pp-tbl tbody tr')].every(tr => { const c = tr.lastElementChild; return c.querySelector('[data-pp="tick"]') && c.querySelector('[data-pp="ask"]'); }); return r && document.querySelector('.pp-tbl thead th:last-child').textContent === 'Adjusted'; }), `${at} the box and Ask the store are on the right of every row`);
  await o.look('office');
  await o.page.click('[data-pp="photo"]'); await o.page.waitForFunction(() => document.querySelector('.pp-dlg img').naturalWidth > 0); check(true, 'the photo opens'); await o.tap('close');
  await o.tap('ask', `[data-id="${second}"]`); await o.page.fill('#pp-ask-t', 'Are the mugs seasonal?'); await o.tap('askok'); await o.page.waitForSelector('text=Waiting on the store');
  is([await o.page.$(box(second)), statusOf(second)], [null, 'question'], `${at} a pallet asked about cannot be ticked until the store answers`);
  await o.page.click(box(first)); await o.page.waitForSelector('[data-pp="undo"]');
  is([await o.page.isChecked(box(first)), statusOf(first), await o.page.$('.pp-tab-n')], [true, 'done', null], `${at} 🔑 ticking the box adjusts the pallet, and its row stays`);
  await o.look('ticked');
  await o.page.click(box(first)); await o.page.waitForFunction(() => /not adjusted any more/.test(document.getElementById('pp-toast').textContent));
  is([await o.page.isChecked(box(first)), statusOf(first)], [false, 'review'], `${at} and unticking takes it back`);
  await o.tap('undo'); await o.page.waitForFunction(() => /marked adjusted/.test(document.getElementById('pp-toast').textContent)); is(statusOf(first), 'done', `${at} Undo puts the tick back`);

  // The store answers by fixing the count.
  await page.evaluate(() => window.navigateToPage('pallet-processing')); await page.waitForSelector('[data-pp="answer"]');
  check(/Are the mugs seasonal/.test(await m.text()), `${at} the question reaches the store`);
  await m.look('asked');
  await m.tap('answer'); await m.look('answer'); await m.tap('reopen'); await page.waitForSelector('[data-qty="10390"]');
  await m.qty('10390', 10); await m.tap('finish'); await page.waitForSelector('[data-pp="scan"]');
  is(w.db.prepare('SELECT status, why FROM pallet_jobs WHERE id = ?').get(second).why, null, `${at} counts that now match the tag drop the old reason`);

  // The log.
  await m.tap('tab', '[data-v="log"]'); await page.waitForSelector('.pp-tile');
  is(await page.$$eval('.pp-tile b', e => e.map(x => x.textContent)), ['2', '38', '0', '1'], `${at} the log's totals`);
  await m.look('log');
  is(await page.$$eval('[data-pp="reopen"]', e => e.length), 1, `${at} only the pallet not adjusted can be fixed`);
  const [dl] = await Promise.all([page.waitForEvent('download'), m.tap('csv')]);
  const csv = fs.readFileSync(await dl.path(), 'utf8').split('\r\n');
  const cells = csv.slice(1).map(r => r.split(','));
  is(cells.map(c => c.slice(-13, -6)), [['P-120126-700002', '50430', 'FGP TJX - SEASONAL - SCG', '30', '10390', 'FG BL HOME - KITCHEN', '10'], ['', '', '', '', '10377', 'FG BL SEASONAL - CHRISTMAS - GM', '20'],
    [TAG, '50202', 'PALLET TJX', '1', '50251', cells[2].at(-8), '3'], ['', '', '', '', '10390', 'FG BL HOME - KITCHEN', '5']], `${at} 🔑 the CSV has a row for each item, and says what the pallet was once`);
  check(cells.every(c => c.includes('BL1')) && /,10,No,Mugs at the bottom/.test(csv[1]), `${at} the rest is on every row`);
  await m.tap('logby', '[data-v="item"]'); check(/20/.test(await m.text('.pp-tbl')), `${at} and by item`); await m.look('items');

  // Pallet types.
  await o.tap('tab', '[data-v="types"]'); await o.page.waitForSelector('[data-pp="edittype"]'); await o.look('types');
  await o.tap('edittype', '[data-v="50186"]'); await o.page.fill('#pp-t-q', '10390'); await o.page.click('#pp-t-list .pp-opt:not([hidden])'); await o.look('edittype'); await o.tap('typeok');
  await o.page.waitForFunction(() => !document.querySelector('.pp-dlg'));
  is((await w.api('u-admin', 'pallet-board')).types.find(x => x.no === '50186').items, ['50055', '10390'], `${at} a pairing can be changed`);
  await o.tap('newitem'); await o.page.fill('#pp-i-no', '50251'); await o.page.fill('#pp-i-name', 'X'); await o.tap('itemok'); await o.page.waitForSelector('#pp-err .pp-note');
  check(/already/.test(await o.text('#pp-err')), `${at} a refusal stays in the dialog`); await o.tap('close');
  await o.done(); await m.done();
});

// ── What goes wrong ────────────────────────────────────────────────────────
const troubles = () => section('troubles', async () => {
  const w = world(), a = await open(w, 'u-mgr1'), { page } = a;
  const { pallet: p } = await startOn(w, 'u-mgr1', { tag: 'P-120126-800001' });
  await page.evaluate(() => window.navigateToPage('pallet-processing')); await a.tap('open');
  await a.tap('add', '[data-item="50251"]'); await a.qty('50251', 2); await a.saved();
  // The Wi-Fi drops.
  a.net.down = true; await a.qty('50251', 7); await page.waitForFunction(() => /Not saved yet/.test(document.getElementById('pp-saved').textContent));
  check(true, 'a dropped connection says so');
  await a.tap('finish'); await page.waitForTimeout(300);
  is(w.db.prepare('SELECT status FROM pallet_jobs WHERE id = ?').get(p.id).status, 'open', '🛑 Finish does not go through with a count unsent');
  is(await page.inputValue('[data-qty="50251"]'), '7', 'and the count typed is kept');
  a.net.down = false; await a.saved();
  is(w.db.prepare('SELECT units FROM pallet_lines WHERE pallet_id = ?').get(p.id).units, 7, 'it sends itself when the connection is back');
  // Saved, but the answer never came.
  a.net.lose = true; await a.qty('50251', 9); await page.waitForFunction(() => /Not saved yet/.test(document.getElementById('pp-saved').textContent)); await a.saved();
  is(await page.inputValue('[data-qty="50251"]'), '9', 'a lost answer is sent again without a false alarm');
  // A second phone on the same pallet.
  await countOn(w, 'u-mgr2', p.id, '50251', 20);
  await a.qty('50251', 10);
  await page.waitForSelector('text=Someone else counted');
  is(await page.inputValue('[data-qty="50251"]'), '20', "🛑 someone else's count is shown, not written over");
  await page.click('[data-act="ok"]');
  await a.qty('50251', 21); await a.saved();
  is(w.db.prepare('SELECT units FROM pallet_lines WHERE pallet_id = ?').get(p.id).units, 21, 'and counting goes on from there');
  // Typing while a save is under way.
  a.net.slow = 400; await a.qty('50251', 22); await page.waitForTimeout(600); await a.qty('50251', 23); await a.saved(); a.net.slow = 0;
  is(w.db.prepare('SELECT units FROM pallet_lines WHERE pallet_id = ?').get(p.id).units, 23, 'typing during a save is saved too');
  // Finished from the other phone.
  await finishOn(w, 'u-mgr2', p.id);
  await a.qty('50251', 24); await page.waitForSelector('[data-act="ok"]'); await page.click('[data-act="ok"]');
  check(await page.isVisible('[data-pp="scan"]'), 'a pallet finished elsewhere closes here');
  // A tag that cannot be read; one with a new type.
  await page.evaluate(() => { document.getElementById('pp-file').click = () => {}; });
  readerOk = false; await a.tap('scan'); await page.setInputFiles('#pp-file', path.join(root, 'icon-192.png')); await page.waitForSelector('#pp-err .pp-note');
  check(await page.isVisible('#pp-v-tag'), 'a photo that cannot be read leaves the boxes to type in'); readerOk = true;
  await page.fill('#pp-v-type', '59999'); check(await page.isVisible('#pp-v-tname'), 'a type not on the list asks its name');
  await page.fill('#pp-v-tag', 'nope'); await a.tap('start'); await page.waitForSelector('#pp-err .pp-note'); check(/P-000000|tag/i.test(await a.text('#pp-err')), 'a wrong pallet ID is explained');
  await a.tap('close');
  // No tag.
  await a.tap('notag'); await page.selectOption('#pp-n-type', '50430'); await a.look('notag'); await a.tap('startnt'); await page.waitForSelector('#pp-err .pp-note');
  await a.tap('ntphoto'); await page.setInputFiles('#pp-file', path.join(root, 'icon-192.png')); await page.waitForSelector('.pp-dlg img');
  is(await page.inputValue('#pp-n-type'), '50430', 'the photo keeps the type picked'); await a.tap('startnt'); await page.waitForSelector('[data-pp="off"]');
  check(/No tag/.test(await a.text('#pp-flags')), 'a pallet with no tag starts, and says so');
  // Cancel.
  await a.tap('cancelp'); await page.click('[data-act="ok"]'); await page.waitForSelector('[data-pp="scan"]');
  is(w.db.prepare("SELECT COUNT(*) AS n FROM pallet_jobs WHERE status = 'cancelled'").get().n, 1, 'a pallet can be cancelled');
  // The office's screen is behind the store's.
  const o = await open(w, 'u-admin'), row = w.db.prepare("SELECT id FROM pallet_jobs WHERE status = 'review'").get(); await o.page.waitForSelector('[data-pp="tick"]');
  await w.api('u-mgr1', 'pallet-reopen', { id: row.id }); await countOn(w, 'u-mgr1', row.id, '50251', 30); await finishOn(w, 'u-mgr1', row.id);
  await o.tap('tick'); await o.page.click('[data-act="ok"]');
  check(/30 ×/.test(await o.text('.pp-tbl')) && !(await o.page.isChecked('[data-pp="tick"]')) && w.db.prepare('SELECT status FROM pallet_jobs WHERE id = ?').get(row.id).status === 'review', '🛑 counts changed behind the office are shown again, not ticked');
  await o.done(); await a.done();
});

// ── Two phones, and answers that never come: every case the review of 2026-12-29 broke ──
const races = () => section('races', async () => {
  const w = world(), a = await open(w, 'u-mgr1'), { page, net } = a;
  const fresh = async (o, lines) => {
    const { pallet } = await startOn(w, 'u-mgr1', { tag: `P-120126-81${String(++ids).padStart(4, '0')}`, ...o });
    for (const [i, u] of Object.entries(lines || {})) await countOn(w, 'u-mgr1', pallet.id, i, u);
    // The last message sits over the list for 6 s: put away, or the click below waits it out and times out on a busy computer.
    await page.evaluate(() => { document.getElementById('pp-toast').innerHTML = ''; window.navigateToPage('pallet-processing'); }); await page.click(`[data-pp="open"][data-id="${pallet.id}"]`); return pallet.id;
  };
  const status = (id) => w.db.prepare('SELECT status FROM pallet_jobs WHERE id = ?').get(id).status;
  const okay = () => page.click('[data-act="ok"]');
  const stuck = () => page.waitForFunction(() => /Not saved yet/.test(document.getElementById('pp-saved').textContent));

  // 1. A count refused on the way to Finish stops the Finish.
  let id = await fresh({}, { 50251: 2 });
  await countOn(w, 'u-mgr2', id, '50251', 5); await a.qty('50251', 7); await a.tap('finish'); await page.waitForSelector('[data-act="ok"]');
  is([status(id), await page.inputValue('[data-qty="50251"]')], ['open', '5'], '🛑 1. Finish does not go ahead on a count that was refused');
  await okay(); await page.waitForTimeout(200); is(status(id), 'open', 'nor after the message is closed');
  id = await fresh({ type: '14279', units: 10 }, { 14279: 2 });
  await a.qty('14279', 9); await a.tap('finish'); await page.waitForSelector('[name=pp-why]');
  await countOn(w, 'u-mgr2', id, '14279', 5); await page.click('text=Damaged'); await a.tap('shortok'); await page.waitForSelector('[data-act="ok"]'); await okay();
  is([status(id), await page.inputValue('[data-qty="14279"]')], ['open', '5'], '🛑 1b. nor from the "what happened" question, asked about another count');

  // 2. A lost answer, then more typing, on one phone.
  id = await fresh({}); await a.tap('add', '[data-item="50251"]'); await a.saved();
  net.lose = true; await a.qty('50251', 5); await stuck(); await a.qty('50251', 9); await a.tap('finish'); await page.waitForSelector('[data-pp="scan"]');
  is([status(id), unitsOf(w, id), await page.$('[data-act="ok"]')], ['review', { 50251: 9 }, null], '🛑 2. a lost answer loses no units and blames nobody');

  // 3. Two phones at 5, each adding one.
  id = await fresh({}, { 50251: 5 }); await countOn(w, 'u-mgr2', id, '50251', 6); await a.tap('inc', '[data-item="50251"]'); await page.waitForSelector('[data-act="ok"]'); await okay();
  is(await page.inputValue('[data-qty="50251"]'), '6', '🛑 3. the second of two phones adding one is told, not dropped');
  await a.tap('inc', '[data-item="50251"]'); await a.saved(); is(unitsOf(w, id), { 50251: 7 }, 'and adds its own');

  // 4. The list was read before a save, and answered after it.
  id = await fresh({}, { 50251: 2 }); net.late = 'pallet-board'; await a.tap('back'); await page.waitForTimeout(100);
  await page.click(`[data-pp="open"][data-id="${id}"]`); await a.tap('inc', '[data-item="50251"]'); await a.saved(); net.release(); await page.waitForTimeout(400);
  is(await page.inputValue('[data-qty="50251"]'), '3', '🛑 4. an old answer is not drawn over a saved count');
  await a.tap('inc', '[data-item="50251"]'); await a.saved(); is(unitsOf(w, id), { 50251: 4 }, 'and the next one counts on from it');

  // 5. Cancelled on the other phone while this one adds an item.
  id = await fresh({}); await w.api('u-mgr2', 'pallet-cancel', { id }); await a.tap('add', '[data-item="50251"]'); await page.waitForSelector('[data-act="ok"]'); await okay();
  await page.waitForSelector('[data-pp="scan"]'); const later = (await startOn(w, 'u-mgr2', { tag: 'P-120126-820001' })).pallet.id;
  await page.evaluate(() => window.navigateToPage('pallet-processing')); await page.waitForSelector(`[data-pp="open"][data-id="${later}"]`);
  is(await page.$(`[data-pp="open"][data-id="${id}"]`), null, '🛑 5. a pallet cancelled elsewhere goes, and the page still refreshes');

  // 6. Remove, when the answer to adding it was lost.
  id = await fresh({}, { 10390: 4 }); net.lose = true; await a.tap('add', '[data-item="50251"]'); await stuck();
  await a.tap('rm', '[data-item="50251"]'); await page.waitForFunction(() => !document.querySelector('[data-qty="50251"]'));
  is(unitsOf(w, id), { 10390: 4 }, '🛑 6. an item whose add was not answered is removed on the server too');
  await a.tap('finish'); await page.waitForSelector('[data-pp="scan"]'); is(status(id), 'review', 'and Finish is not stopped by it');

  // 8. Start pallet, its answer lost: with a tag, and without.
  const count = () => w.db.prepare('SELECT COUNT(*) AS n FROM pallet_jobs').get().n; let had = count();
  await page.evaluate(() => { document.getElementById('pp-file').click = () => {}; });
  await a.tap('type'); await page.fill('#pp-v-tag', 'P-120126-830001'); await page.fill('#pp-v-type', '50202'); await page.fill('#pp-v-qty', '1');
  net.lose = true; await a.tap('start'); await page.waitForSelector('#pp-err .pp-note'); await a.tap('start'); await page.waitForSelector('#pp-q');
  is([count() - had, /830001/.test(await a.text())], [1, true], '🛑 8. Start pressed again opens the pallet it had started'); await a.tap('back');
  had = count(); await a.tap('notag'); await page.selectOption('#pp-n-type', '50202'); await a.tap('ntphoto'); await page.setInputFiles('#pp-file', path.join(root, 'icon-192.png')); await page.waitForSelector('.pp-dlg img');
  net.lose = true; await a.tap('startnt'); await page.waitForSelector('#pp-err .pp-note'); await a.tap('startnt'); await page.waitForSelector('#pp-q');
  is(count() - had, 1, '🛑 8b. with no tag too: one pallet, not two');
  // Finish, its answer lost.
  await a.tap('add', '[data-item="50251"]'); await a.qty('50251', 3); await a.saved();
  net.lose = true; await a.tap('finish'); await page.waitForFunction(() => /connection/i.test(document.getElementById('pp-saved').textContent)); await a.tap('finish'); await page.waitForSelector('[data-pp="scan"]');
  check(/sent to the office: 3 units/.test(await a.toast()), 'a Finish whose answer was lost is not blamed on someone else');

  // 9. Undo, after leaving the pallet and coming back.
  id = await fresh({}, { 50251: 12 }); await a.tap('rm', '[data-item="50251"]'); await page.waitForSelector('[data-pp="undo"]');
  await a.tap('back'); await page.click(`[data-pp="open"][data-id="${id}"]`); await a.tap('undo'); await a.saved();
  is([await a.text('#pp-total'), unitsOf(w, id)], ['12 units', { 50251: 12 }], '🛑 9. Undo shows what it put back');

  // Two items typed; one refused while the other has not been sent yet.
  id = await fresh({}, { 50251: 2, 10390: 2 }); await countOn(w, 'u-mgr2', id, '50251', 6); net.slow = 400;
  await a.qty('50251', 3); await page.waitForTimeout(600); await a.qty('10390', 8); await page.waitForSelector('[data-act="ok"]');
  is(await page.inputValue('[data-qty="10390"]'), '8', '🛑 one count refused does not wipe another still being typed'); net.slow = 0; await okay(); await a.saved();
  is(unitsOf(w, id), { 10390: 8, 50251: 6 }, 'and both end up right');

  // The office narrows the pallet type while a store is counting: the item now needs a note, so the save is refused.
  id = await fresh({ type: '30335' }); await w.api('u-admin', 'pallet-type-save', { type: '30335', items: ['50251'] });
  await a.tap('add', '[data-item="10390"]'); await page.waitForSelector('[data-act="ok"]'); await okay();
  is([await page.$('[data-qty="10390"]'), await a.text('#pp-saved')], [null, 'Saved'], '🛑 5b. a refused item goes, and the page is not left waiting to send it');
  await a.done();

  // 7. The office counts at one store, then goes back to its list.
  await startOn(w, 'u-mgr2', { store: 'BL4', tag: 'P-120126-840001' }).then(async ({ pallet }) => { await countOn(w, 'u-mgr2', pallet.id, '50251', 1); await finishOn(w, 'u-mgr2', pallet.id); });
  const o = await open(w, 'u-admin'); await o.tap('tab', '[data-v="process"]'); is(await o.page.inputValue('#pp-store'), 'BL1', 'counting is at one store');
  await o.tap('tab', '[data-v="log"]'); await o.page.waitForSelector('text=P-120126-840001'); check(true, "🛑 7. the log still shows every store's pallets");
  await o.done();
});

// ── The office ticking its way down the log ────────────────────────────────
const office = () => section('office', async () => {
  const w = world(), ready = async (n, store = 'BL1') => { const u = store === 'BL1' ? 'u-mgr1' : 'u-mgr2', { pallet } = await startOn(w, u, { store, tag: `P-120126-85${String(n).padStart(4, '0')}` }); await countOn(w, u, pallet.id, '50251', n); await finishOn(w, u, pallet.id); return pallet.id; };
  const a = await ready(1), b1 = await ready(2), c = await ready(3), old = await ready(4, 'BL4');
  w.db.prepare("UPDATE pallet_jobs SET finished_day = '2026-01-15', finished_at = '2026-01-15T15:00:00.000Z' WHERE id = ?").run(old);
  const o = await open(w, 'u-admin'), { page, net } = o, box = (id) => `[data-pp="tick"][data-id="${id}"]`, status = (id) => w.db.prepare('SELECT status FROM pallet_jobs WHERE id = ?').get(id).status;
  await page.waitForSelector(box(a));
  is([await page.$(box(old)), await page.$eval('.pp-tab-n', e => e.textContent)], [null, '4'], 'the log is one month; the number on the tab counts them all');

  // Several ticked in a row, before the first is answered.
  net.slow = 400; for (const id of [a, b1, c]) await page.click(box(id));
  is(await page.$$eval('[data-pp="tick"]', e => e.map(x => x.checked)), [true, true, true], 'a box shows its tick at once');
  await page.waitForFunction(() => !document.querySelector('[data-pp="ask"]')); net.slow = 0;
  is([a, b1, c].map(status), ['done', 'done', 'done'], '🛑 boxes ticked in a row are all saved, none dropped');
  is(await page.$$eval('[data-pp="tick"]', e => e.map(x => x.checked)), [true, true, true], 'and stay ticked');

  // No connection; then an answer that never comes.
  net.down = true; await page.click(box(a)); await page.click('[data-act="ok"]'); net.down = false;
  is([await page.isChecked(box(a)), status(a)], [true, 'done'], '🛑 a tick that could not be changed goes back to what is saved');
  net.lose = true; await page.click(box(a)); await page.click('[data-act="ok"]'); is(status(a), 'review', '(it was saved; the answer was lost)');
  await page.click(box(a)); await page.waitForFunction(() => /not adjusted any more/.test(document.getElementById('pp-toast').textContent));
  is([await page.isChecked(box(a)), await page.$('[data-act="ok"]')], [false, null], 'pressed again it settles, and blames nobody');

  // Typing a question while a tick is still being saved.
  net.slow = 500; await page.click(box(a)); await ready(5); net.slow = 0; await o.tap('tab', '[data-v="log"]'); const e = w.db.prepare("SELECT id FROM pallet_jobs WHERE tag = 'P-120126-850005'").get().id; await page.waitForSelector(box(e));
  net.slow = 500; await page.click(box(b1)); await o.tap('ask', `[data-id="${e}"]`); await page.fill('#pp-ask-t', 'Which one is this?'); await page.waitForTimeout(900); net.slow = 0;
  is([await page.inputValue('#pp-ask-t'), status(b1)], ['Which one is this?', 'review'], '🛑 a tick answered meanwhile does not wipe the question being typed'); await o.tap('close');

  // The filter: whichever month, and the way back.
  await o.tap('logby', '[data-v="todo"]'); await page.waitForSelector(box(old));
  is([await page.$('.pp-tile'), await page.$('#pp-month'), await page.$$eval('[data-pp="tick"]', x => x.map(y => +y.dataset.id))], [null, null, [old, b1, e]], '🛑 Not adjusted has every month, oldest first');
  await o.look('todo');
  await page.click(box(old)); await page.waitForFunction(x => !document.querySelector(x), box(old)); is(status(old), 'done', 'ticked, it leaves that list');
  await o.tap('undo'); await page.waitForSelector(box(old)); is(status(old), 'review', '🛑 and Undo brings it back');
  await page.selectOption('#pp-store', 'BL14'); check(/at .* has been adjusted/.test(await o.text()), 'an empty list names the store it is narrowed to');
  await o.done();
});

// ── Who sees what ──────────────────────────────────────────────────────────
const who = () => section('who', async () => {
  const w = world();
  await startOn(w, 'u-mgr2', { store: 'BL4', tag: 'P-120126-900001' });
  const [e, s, m2] = await Promise.all([open(w, 'u-exec'), open(w, 'u-staff'), open(w, 'u-mgr2')]);
  is(await e.tabs(), ['Log'], 'an executive reads the log and counts nothing');
  await e.page.waitForSelector('.pp-tile'); is(await e.page.inputValue('#pp-store'), 'all', 'for every store they hold');
  is(await s.tabs(), ['Process', 'Log'], 'an associate given the page processes pallets');
  check(await s.page.isVisible('#bn-pallet-processing'), 'and has it on the phone bar');
  check(!(await m2.page.isVisible('#bn-pallet-processing')), "a manager's bar is unchanged");
  await m2.page.selectOption('#pp-store', 'BL4'); check(/900001/.test(await m2.text()), 'two stores: each has its own pallets');
  await m2.page.selectOption('#pp-store', 'BL1'); check(!/900001/.test(await m2.text()), 'and not the other one');
  const bare = world(); for (const t of ['pallet_messages', 'pallet_lines', 'pallet_jobs', 'pallet_types', 'pallet_items']) bare.db.exec(`DROP TABLE ${t}`);
  const said = await open(bare, 'u-mgr1').then(() => 'tabs', x => x.message);
  check(/isn't set up yet/.test(said), `before the migration it says so (${said.slice(0, 80)})`);
  for (const h of [e, s, m2]) await h.done();
});

// ONLY=journey|troubles|who|races|office runs one part.
const only = process.env.ONLY;
if (!only || only === 'journey') await Promise.all([journey('light', 390), journey('dark', 390), journey('light', 1280), journey('dark', 1280)]);
await Promise.all([(!only || only === 'troubles') && troubles(), (!only || only === 'who') && who(), (!only || only === 'races') && races(), (!only || only === 'office') && office()]);
await b.close(); srv.close();
console.log(`\n${n - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
