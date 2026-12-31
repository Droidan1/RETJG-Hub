// Hub › Website › Check in (slice T3 of docs/plans/bin-tickets.md, §4.5 "At the door"), driven in a REAL BROWSER
// against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-bin-checkin.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-bin-tickets-door.mjs proves the worker: who reaches the door, never past a ticket's people, a second scan
// refused, release only from the line-by time. It cannot see that the page sends the admitted count it SHOWED, shows
// the server's words and the ticket as it is now after a 409 (and never tries again), names the other store, keeps
// Admit from a view-only grant, asks before Release and Restore, reads only a ticket's own QR text (the real camera
// loop, on Chrome's fake camera, with the decoder answering), stops the camera when the page is left, prints one
// page, keeps a hostile server string as text, keeps its <style> to itself, fits a 390 px phone with 44 px controls,
// or reads in both themes. That is here.
//
// 🛑 THE APP'S THEME IS A `.dark` CLASS FROM localStorage — set, then ASSERTED before measuring. Contrast is computed
// from getComputedStyle against the composited ground, never judged from a screenshot, and never against the local
// tailwind.css (dist/ is built fresh by build.sh, with its dark: variants).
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
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0].split('#')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [];
const check = (c, m) => { results.push([!!c, m]); };
const eq = (got, want, m) => { const same = JSON.stringify(got) === JSON.stringify(want); check(same, `${m}${same ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`); };

// ── Fixtures: what handleTicketDoorAction answers (ticketDoorItem's fields, exactly) ──
// Friday Dec 4 2026 at Coliseum; Eastern is UTC-5, so the 8:45 line-by is 13:45Z.
const O = (id, extra) => ({ id, store: 'BL1', date: '2026-12-04', status: 'confirmed', name: 'Someone', qty: 1, numbers: [], shortCode: 'AAA-222',
  admitted: 0, admittedAt: null, admittedBy: null, releasedAt: null, emailEnd: null, ...extra });
const ORDERS = [
  O(1, { name: 'Sam Lee', qty: 1, numbers: [3], shortCode: 'ABC-2D2', emailEnd: 'mlee' }),
  O(2, { name: 'Pat Smith', qty: 2, numbers: [12, 13], shortCode: 'K7Q-4M2', emailEnd: 'mith' }),
  O(3, { name: 'Lone Ranger', qty: 2, numbers: [30, 31], shortCode: 'LRN-3X4', emailEnd: 'nger', admitted: 1, admittedAt: '2026-12-04T13:41:00.000Z', admittedBy: 'Sam' }),
  O(4, { name: 'Dee Done', qty: 1, numbers: [7], shortCode: 'DDN-7Y8', emailEnd: 'done', admitted: 1, admittedAt: '2026-12-04T13:30:00.000Z', admittedBy: 'Kim' }),
  O(5, { name: 'Gone', qty: 1, numbers: [], shortCode: 'GNE-5Z6', status: 'cancelled' }),
  O(6, { name: 'Next Week', qty: 1, numbers: [7], shortCode: 'NXT-8W9', date: '2026-12-11' }),
  O(7, { name: 'Dupont Person', qty: 1, numbers: [5], shortCode: 'DUP-2A3', store: 'BL4' }),
];
const BIG = Array.from({ length: 40 }, (_, i) => O(100 + i, { name: `Person Number ${i + 1}`, qty: 1 + (i % 2), numbers: i % 2 ? [2 * i + 1, 2 * i + 2] : [2 * i + 1],
  shortCode: `P${'ABCDEFGHJK'[i % 10]}Q-${2 + (i % 8)}MZ`, emailEnd: 'abcd' }));
const QR = (store, date, code) => `BLT1:${store}:${date}:${code}`;

function mocks({ who, dark, ORDERS, mode }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
    localStorage.setItem('ptrHintShown', '1'); localStorage.setItem('swipeBackHintShown', '1');
    sessionStorage.setItem('retjg.activeBusiness', 'bl');
  } catch (e) {}
  window.__calls = []; window.__posts = [];
  window.__fail = {};   // __fail[action] = { status, code, error, ...extra }: answers that action once with a refusal
  window.__printed = 0; window.print = () => { window.__printed++; };
  window.__vibrated = 0; try { navigator.vibrate = () => { window.__vibrated++; return true; }; } catch (e) {}
  const st = { orders: JSON.parse(JSON.stringify(ORDERS)), on: ['BL1', 'BL4'],
    today: mode === 'thursday' ? '2026-12-03' : '2026-12-04',
    now: mode === 'late' ? '2026-12-04T13:50:00.000Z' : mode === 'closed' ? '2026-12-04T14:05:00.000Z' : mode === 'thursday' ? '2026-12-03T23:00:00.000Z' : '2026-12-04T13:20:00.000Z' };
  // Check-in closes at 9:00 AM (14:00Z; migration-115). 'staleclose': the server's last word said open, but the time it
  // gave has passed (the page must go by the time too).
  const closeAt = date => mode === 'staleclose' ? `${date}T13:00:00.000Z` : `${date}T14:00:00.000Z`;
  const closedOn = date => mode !== 'staleclose' && (date < st.today || (date === st.today && st.now >= closeAt(date)));
  window.__st = st;
  const FIN = ['superuser', 'admin', 'executive', 'manager'];
  const fin = FIN.includes(who.role), lvl = { view: 1, edit: 2 }[(who.pages || {})['bin-checkin']] || 0;
  const mgr = ['superuser', 'admin', 'manager'].includes(who.role);
  const all = who.role === 'superuser' || who.role === 'admin';
  const sees = code => all || (Array.isArray(who.stores) && who.stores.includes(code));
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  const only = (b, keys) => Object.keys(b).find(k => !keys.includes(k));
  const item = o => ({ id: o.id, status: o.status, name: o.name, qty: o.qty, numbers: o.numbers, shortCode: o.shortCode, admitted: o.admitted,
    admittedAt: o.admittedAt, admittedBy: o.admittedBy, releasedAt: o.releasedAt, emailEnd: o.emailEnd });
  const lineByAt = date => `${date}T13:45:00.000Z`;
  window.fetch = async (u, o = {}) => {
    const url = new URL(String(u), location.href);
    const action = url.searchParams.get('action');
    // The page's own files pass through to the server (lesson 2026-12-09: a blanket mock hides real failures).
    if (!action && url.origin === location.origin) return window.__realFetch(u, o);
    window.__calls.push(action + (url.searchParams.get('store') ? ':' + url.searchParams.get('store') : ''));
    const body = o.body && typeof o.body === 'string' ? JSON.parse(o.body) : null;
    if (body) window.__posts.push({ action, body });
    if (action === 'auth-me') return J(who);
    if (!/^ticket-/.test(action)) return J({ ok: true });
    if (mode === 'not-migrated') return J({ error: "Bin tickets aren't set up on the server yet.", code: 'NOT_MIGRATED' }, 503);
    if (window.__fail[action]) { const f = window.__fail[action]; delete window.__fail[action]; const { status, ...rest } = f; return J(rest, status); }
    const isRead = action === 'ticket-door';
    if ((o.method || 'GET') !== (isRead ? 'GET' : 'POST')) return J({ error: 'Method not allowed' }, 405);
    // The route's page gate (requirePage): a financial role passes; staff and associates by their grant.
    const need = ['ticket-admit', 'ticket-release'].includes(action) ? 2 : 1;
    if (!fin && action !== 'ticket-unrelease' && lvl < need) return J({ error: 'Forbidden', code: need === 2 ? 'NEED_PAGE_EDIT' : 'NEED_PAGE_VIEW', page: 'bin-checkin' }, 403);
    const isToday = d => d === st.today;
    const find = id => st.orders.find(x => x.id === id);
    switch (action) {
      case 'ticket-door': {
        const stores = ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'].filter(s => st.on.includes(s) && sees(s));
        const store = url.searchParams.get('store') || stores[0] || null;
        if (!store) return J({ ok: true, stores: [], store: null, canEdit: false });
        if (!sees(store)) return J({ error: 'Forbidden for this store', code: 'STORE' }, 403);
        const date = url.searchParams.get('date') || (mode === 'moved' ? '2026-12-05' : '2026-12-04');   // 'moved': that week's sale is on Saturday
        const orders = st.orders.filter(x => x.store === store && x.date === date && x.status === 'confirmed').map(item)
          .sort((a, b) => (a.numbers[0] ?? 1e9) - (b.numbers[0] ?? 1e9) || a.id - b.id);
        const people = orders.reduce((n, x) => n + x.qty, 0), admitted = orders.reduce((n, x) => n + x.admitted, 0);
        const notIn = orders.filter(x => !x.releasedAt && x.admitted < x.qty).reduce((n, x) => n + x.qty - x.admitted, 0);
        return J({ ok: true, stores, store, date, today: st.today, timezone: 'America/New_York', lineBy: '08:45', lineByAt: lineByAt(date),
          isToday: isToday(date), canEdit: who.role !== 'executive', canRelease: mgr && isToday(date) && st.now >= lineByAt(date) && notIn > 0,
          now: st.now, canRestore: mgr && !closedOn(date), checkInCloses: '09:00', checkInClosesAt: closeAt(date), checkInClosed: closedOn(date),
          counts: { reservations: orders.length, people, admitted, notIn, released: orders.filter(x => x.releasedAt).length }, orders });
      }
      case 'ticket-lookup': {
        const bad = only(body, ['store', 'date', 'code']);
        if (bad) return J({ error: `Unsupported field: ${bad}` }, 400);
        if (!sees(body.store)) return J({ error: 'Forbidden for this store', code: 'STORE' }, 403);
        const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), shaped = `${code.slice(0, 3)}-${code.slice(3)}`;
        if (!/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/.test(shaped)) return J({ error: 'A code is 6 letters and numbers, like K7Q-4M2', code: 'BAD_CODE' }, 400);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) return J({ error: 'date is YYYY-MM-DD' }, 400);
        const x = st.orders.find(y => y.store === body.store && y.date === body.date && y.shortCode === shaped);
        if (!x) return J({ error: 'No ticket matches', code: 'NOT_FOUND' }, 404);
        return J({ ok: true, date: x.date, isToday: isToday(x.date), item: item(x) });
      }
      case 'ticket-admit': {
        if (who.role === 'executive') return J({ error: 'Your account can see the door list but not check people in.', code: 'EDIT' }, 403);
        const bad = only(body, ['id', 'count', 'expectedAdmitted']);
        if (bad) return J({ error: `Unsupported field: ${bad}` }, 400);
        if (!Number.isInteger(body.id) || !Number.isInteger(body.count) || body.count < 1 || !Number.isInteger(body.expectedAdmitted) || body.expectedAdmitted < 0) {
          return J({ error: 'id, count (1 or more) and expectedAdmitted are whole numbers' }, 400);
        }
        const x = find(body.id);
        if (!x) return J({ error: 'No ticket matches', code: 'NOT_FOUND' }, 404);
        if (!sees(x.store)) return J({ error: 'Forbidden for this store', code: 'STORE' }, 403);
        if (!isToday(x.date)) return J({ error: `This ticket is for ${x.date}, not today.`, code: 'NOT_TODAY', item: item(x) }, 409);
        if (x.status !== 'confirmed') return J({ error: "This ticket isn't confirmed.", code: 'NOT_ACTIVE', item: item(x) }, 409);
        if (x.releasedAt) return J({ error: 'This ticket was forfeited at the line-by time.', code: 'RELEASED', item: item(x) }, 409);
        if (st.now >= `${x.date}T14:00:00.000Z`) return J({ error: 'Check-in closed at 9:00 AM.', code: 'CHECKIN_CLOSED', item: item(x) }, 409);
        if (body.expectedAdmitted + body.count > x.qty) return J({ error: `This ticket is for ${x.qty}.`, code: 'TOO_MANY', item: item(x) }, 400);
        if (x.admitted !== body.expectedAdmitted) {
          return J(x.admitted >= x.qty ? { error: `Already checked in: ${x.admitted} of ${x.qty}.`, code: 'ALREADY', item: item(x) }
            : { error: 'This ticket changed since you opened it.', code: 'STALE', item: item(x) }, 409);
        }
        x.admitted += body.count; x.admittedAt = st.now; x.admittedBy = (who.name || 'staff').split(' ')[0];
        return J({ ok: true, item: item(x) });
      }
      case 'ticket-release': {
        if (!mgr) return J({ error: 'Forbidden', code: 'EDIT' }, 403);
        const bad = only(body, ['store', 'date']);
        if (bad) return J({ error: `Unsupported field: ${bad}` }, 400);
        if (!sees(body.store)) return J({ error: 'Forbidden for this store', code: 'STORE' }, 403);
        if (body.date !== st.today) return J({ error: "Only today's Friday can be released.", code: 'NOT_TODAY' }, 409);
        if (st.now < lineByAt(body.date)) return J({ error: 'Not before 8:45 AM.', code: 'TOO_EARLY', lineByAt: lineByAt(body.date) }, 409);
        let released = 0;
        for (const x of st.orders) if (x.store === body.store && x.date === body.date && x.status === 'confirmed' && !x.releasedAt && x.admitted < x.qty) { x.releasedAt = st.now; released++; }
        return J({ ok: true, released });
      }
      case 'ticket-unrelease': {
        if (!mgr) return J({ error: 'Forbidden', code: 'EDIT' }, 403);
        const bad = only(body, ['id']);
        if (bad) return J({ error: `Unsupported field: ${bad}` }, 400);
        const x = find(body.id);
        if (!x) return J({ error: 'No ticket matches', code: 'NOT_FOUND' }, 404);
        if (!x.releasedAt) return J({ error: "This ticket isn't released.", code: 'NOT_RELEASED', item: item(x) }, 409);
        x.releasedAt = null;
        return J({ ok: true, item: item(x) });
      }
    }
    return J({ error: 'Unknown action' }, 404);
  };
}

const b = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const live = new Set();
async function open(who, { dark = true, width = 1440, height = 900, mobile = false, mode = null, orders = ORDERS, go = true } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    timezoneId: 'America/New_York', locale: 'en-US' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [], consoleErrs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // A console error from a request this harness refuses (the CDN scripts, fonts) is the harness, not the page.
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) consoleErrs.push(m.text()); });
  await page.route(x => !x.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(() => { window.__realFetch = window.fetch.bind(window); });
  await page.addInitScript(mocks, { who, dark, ORDERS: orders, mode });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__calls?.includes('auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(900);
  if (go) await openCK(page);
  return { page, errs, consoleErrs };
}
async function openCK(page) {
  await page.evaluate(() => window.navigateToPage('bin-checkin'));
  await page.waitForTimeout(600);
}
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const SHOTS = process.env.SHOTS;
const shot = (page, name) => SHOTS ? page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }) : null;
const settle = page => page.waitForTimeout(400);
const norm = s => String(s).replace(/[\s  ]+/g, ' ').trim();
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent || '', sel).then(norm);
const posts = (page, action) => page.evaluate(a => window.__posts.filter(p => p.action === a).map(p => p.body), action);
const calls = (page, action) => page.evaluate(a => window.__calls.filter(c => c === a || c.startsWith(a + ':')), action);
const visiblePages = page => page.$$eval('[id^="page-"]', ps => ps.filter(p => !p.classList.contains('hidden')).map(p => p.id));
const row = id => `#ck-rows tr[data-id="${id}"]`;
const rowText = (page, id) => text(page, row(id));
const msgUnder = (page, id) => page.evaluate(sel => {
  const r = document.querySelector(sel), n = r && r.nextElementSibling;
  return n && n.classList.contains('ck-msgrow') ? n.textContent : '';
}, row(id)).then(norm);
const cardButtons = page => page.$$eval('#ck-result button', bs => bs.map(x => x.textContent.trim()));
const rowButtons = (page, id) => page.$$eval(row(id) + ' button', bs => bs.map(x => x.textContent.trim()));
const allRowButtons = page => page.$$eval('#ck-rows tbody button', bs => bs.map(x => x.textContent.trim()));
const banner = page => text(page, '#ck-result .ck-banner');
const bannerTone = page => page.evaluate(() => (document.querySelector('#ck-result .ck-banner')?.className.match(/ck-banner-(\w+)/) || [])[1] || null);
async function typeCode(page, code) { await page.fill('#ck-code', code); await page.click('#ck-find-btn'); await settle(page); }
async function answer(page, button) {
  const dlg = page.locator('body > [role="dialog"][aria-modal="true"]').last();
  await dlg.waitFor({ state: 'visible', timeout: 3000 });
  const msg = norm(await dlg.textContent());
  await dlg.locator('button', { hasText: button }).first().click();
  await settle(page);
  return msg;
}
const pressable = (page, sel) => page.evaluate(s => {
  const e = document.querySelector(s); if (!e) return 'missing';
  e.scrollIntoView({ block: 'center' });
  const r = e.getBoundingClientRect();
  if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) return `off-screen ${JSON.stringify([r.left, r.right, r.top, r.bottom])}`;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit && (hit === e || e.contains(hit)) ? 'ok' : `covered by ${hit && (hit.id || hit.className || hit.tagName)}`;
}, sel);

// Contrast of each visible text node (and filled field) under sel, against its composited ground.
const CONTRAST = (sel) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, bb]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bb);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; };
  const over = (f, g) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + g[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255], st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue;
      const a = c.length > 3 ? c[3] : 1; if (a === 0) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const kind = e => e.closest('.ck-chip') ? 'badge' : e.closest('.ck-banner') ? 'banner' : e.closest('button') ? 'button' : e.closest('.ck-tbl') ? 'table'
    : (e.matches('input,select') ? 'field' : 'other');
  const out = [];
  for (const el of document.querySelectorAll(sel + ' *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const field = /^(INPUT|SELECT)$/.test(el.tagName) && !['checkbox', 'range'].includes(el.type) && (el.value || el.tagName === 'SELECT');
    if (!own && !field) continue;
    if (el.closest('style')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) continue;
    if (el.closest('button:disabled') || el.disabled) continue;   // disabled controls are exempt from 1.4.3
    const fg = parse(cs.color); if (!fg) continue;
    const g = ground(el); const [l1, l2] = [lum(over(fg, g)), lum(g)].sort((a, c) => c - a);
    const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
    out.push({ kind: kind(el), text: (el.value || el.textContent).trim().slice(0, 30), need: (px >= 24 || (bold && px >= 18.66)) ? 3 : 4.5,
      ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 });
  }
  return out;
};
const lowest = {};
async function readable(page, sel, t, theme) {
  await page.waitForTimeout(250);   // past any colour transition (lesson 2026-09-10)
  const rows = await page.evaluate(CONTRAST, sel);
  const bad = rows.filter(r => r.ratio < r.need);
  for (const r of rows) { const k = `${theme} ${r.kind}`; lowest[k] = Math.min(lowest[k] ?? Infinity, r.ratio); }
  check(rows.length > 0 && bad.length === 0,
    `[${t}] ${sel} clears AA (${rows.length} nodes, worst ${rows.length ? Math.min(...rows.map(r => r.ratio)) : '—'}:1)`
    + bad.slice(0, 6).map(x => `\n      ✗ ${x.ratio}:1 need ${x.need} [${x.kind}] "${x.text}"`).join(''));
}
const noSideways = (page, t) => page.evaluate(() => {
  const doc = document.documentElement.scrollWidth <= innerWidth;
  const inner = [...document.querySelectorAll('#page-bin-checkin .ck-panel, #page-bin-checkin .ck-tblwrap')]
    .filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.id || e.className);
  const out = [...document.querySelectorAll('#page-bin-checkin button, #page-bin-checkin input, #page-bin-checkin select')]
    .filter(e => e.getClientRects().length && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
    .map(e => (e.textContent || e.id).trim().slice(0, 20));
  return { doc, sw: document.documentElement.scrollWidth, inner, out };
}).then(r => check(r.doc && !r.inner.length && !r.out.length,
  `[${t}] no sideways scroll: page ${r.sw}px, no panel or table scrolls inside, no control past the edge ${JSON.stringify({ inner: r.inner, out: r.out })}`));
const tallEnough = (page, t) => page.evaluate(() => [...document.querySelectorAll('#page-bin-checkin button, #page-bin-checkin input, #page-bin-checkin select')]
  .filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
  .map(e => ({ what: (e.textContent || e.placeholder || e.id).trim().slice(0, 24), h: Math.round(e.getBoundingClientRect().height * 10) / 10 })))
  .then(cs => { const short = cs.filter(c => c.h < 44);
    check(cs.length >= 5 && !short.length, `[${t}] every control is at least 44px tall on the phone (${cs.length} controls, shortest ${Math.min(...cs.map(c => c.h))}px) ${short.length ? JSON.stringify(short.slice(0, 5)) : ''}`); });

const BL = [{ id: 'bl', name: 'Bargain Lane' }];
const SUPER = { authenticated: true, email: 'brian@bargainlane.com', name: 'Brian', role: 'superuser', stores: null, pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'a@bargainlane.com', name: 'Ada Admin', role: 'admin', stores: null, pages: {}, businesses: BL };
const MANAGER = { authenticated: true, email: 'coliseum@bargainlane.com', name: 'Cole Manager', role: 'manager', stores: ['BL1'], pages: {}, businesses: BL };
const SB_MANAGER = { authenticated: true, email: 'sb@bargainlane.com', name: 'Sam', role: 'manager', stores: ['BL2'], pages: {}, businesses: BL };
const ASSOC = pages => ({ authenticated: true, email: 'assoc_7@associate.invalid', name: 'Dee Ramirez', role: 'staff', associate: true, pages, stores: ['BL1'], businesses: BL });
const VIEWER = ASSOC({ 'bin-checkin': 'view' }), DOOR = ASSOC({ 'bin-checkin': 'edit' }), DUMPER = ASSOC({ 'bin-dump': 'edit' });

// ── 1. Each width and theme: a Coliseum manager at the door, after the line-by time ───────────
for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';
  for (const [w, h, mobile, label] of [[1440, 900, false, 'desktop'], [390, 844, true, 'phone']]) {
    const tw = `${label} ${t}`;
    await section(`1 manager ${tw}`, async () => {
      const { page, errs, consoleErrs } = await open(MANAGER, { dark, width: w, height: h, mobile, mode: 'late' });
      check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${tw}] the .dark class matches the theme under test`);
      check(await page.evaluate(() => { const n = document.getElementById('nav-bin-checkin');
        return !n.classList.contains('hidden') && n.closest('#nav-website-sub') !== null && n.previousElementSibling?.id === 'nav-bin-tickets'; }),
        `[${tw}] a Coliseum manager has Check in in the Website group, right after Bin Tickets`);
      eq(await visiblePages(page), ['page-bin-checkin'], `[${tw}] the page opens`);
      eq(await text(page, '#page-bin-checkin h1'), 'Check in', `[${tw}] titled "Check in"`);
      eq(await text(page, '#ck-sub'), 'Coliseum · Friday, December 4 · line by 8:45 AM · check-in closes 9:00 AM', `[${tw}] the subtitle names the store, the Friday, the line-by time and when check-in closes`);
      eq(await page.$$eval('#ck-head .ck-tile', ts => ts.map(x => [x.querySelector('.ck-tile-l').textContent, x.querySelector('.ck-tile-v').textContent])),
        [['Reserved', '6'], ['Checked in', '2'], ['Not in yet', '4']], `[${tw}] counts: people reserved, checked in, not in yet (no Forfeited tile before any)`);
      check(/4 tickets/.test(await text(page, '#ck-head .ck-tile')), `[${tw}] and how many tickets`);
      check(!(await page.$('#ck-store')), `[${tw}] no store picker for one store`);
      check(!(await page.$('#ck-head .ck-status')), `[${tw}] no "next Friday" note on the Friday itself`);
      eq(await page.$$eval('#ck-rows tbody tr[data-id]', rs => rs.map(r => r.querySelector('td.k').textContent)), ['3', '7', '12, 13', '30, 31'], `[${tw}] the list is in line-number order`);
      eq(await page.$$eval('#ck-rows tbody tr[data-id] .ck-chip', cs => cs.map(c => c.textContent)), ['Not in', 'In', 'Not in', 'Partly in'], `[${tw}] each with its state`);
      eq(await allRowButtons(page), ['Admit', 'Admit 1', 'Admit'], `[${tw}] Admit on each ticket with someone still to come ("Admit 1" where more than one can)`);
      check(/Lone Ranger…nger@/.test(await rowText(page, 3)) && /1 of 2/.test(await rowText(page, 3)), `[${tw}] a row has the name, the email's last letters and x of y (${await rowText(page, 3)})`);
      check(await page.evaluate(() => !document.getElementById('ck-release').hidden), `[${tw}] Release is offered after 8:45 to a manager (canRelease)`);
      const legend = await text(page, '#ck-list .ck-legend');
      for (const s of ['Not in', 'Partly in', 'In', 'Forfeited']) check(legend.includes(s), `[${tw}] the legend explains "${s}"`);
      // A ticket found by its code: the card, with Admit 1 … Admit all.
      await typeCode(page, 'k7q 4m2');
      check(/Pat Smith/.test(await text(page, '#ck-result .ck-name')), `[${tw}] a typed code finds the ticket`);
      eq(await cardButtons(page), ['Admit 1', 'Admit all 2'], `[${tw}] with Admit 1 and Admit all 2`);
      check(/12, 13/.test(await text(page, '#ck-result .ck-big')), `[${tw}] showing its line numbers large`);
      if (label === 'desktop') {
        eq(await page.evaluate(() => [...document.querySelectorAll('#ck-rows th')].map(th => getComputedStyle(th).textAlign)),
          ['left', 'left', 'left', 'right', 'left', 'left'], `[${tw}] header alignment: text left, figures right`);
        eq(await page.evaluate(s => [...document.querySelectorAll(s + ' td')].map(td => getComputedStyle(td).textAlign), row(2)),
          ['left', 'left', 'left', 'right', 'left', 'left'], `[${tw}] and the cells under them`);
      } else {
        check(await page.evaluate(() => document.querySelector('#ck-rows thead').getBoundingClientRect().height <= 1), `[${tw}] the header row steps aside on a phone`);
        check(/Code K7Q-4M2/.test(await rowText(page, 2)) && /In 0 of 2/.test(await rowText(page, 2)), `[${tw}] and each figure carries its label (${await rowText(page, 2)})`);
        await tallEnough(page, tw);
      }
      for (const sel of ['#ck-scan-btn', '#ck-code', '#ck-find-btn', '#ck-result [data-act="admit"]', `${row(1)} [data-act="admit"]`, '#ck-filter', '#ck-print-btn', '#ck-release']) {
        eq(await pressable(page, sel), 'ok', `[${tw}] ${sel} can be pressed (on screen, nothing over it)`);
      }
      await noSideways(page, tw);
      await readable(page, '#page-bin-checkin', tw, t);
      // Every banner tone and a row message are part of the page too.
      await page.click('#ck-result [data-act="admit"][data-count="1"]'); await settle(page);
      await page.click(`${row(1)} [data-act="admit"]`); await settle(page);
      await typeCode(page, 'DDN-7Y8');
      check(await bannerTone(page) === 'bad', `[${tw}] a ticket already all in reads red`);
      await readable(page, '#page-bin-checkin', `${tw} after admits`, t);
      await typeCode(page, 'LRN-3X4');
      check(await bannerTone(page) === 'info', `[${tw}] a ticket partly in says so first`);
      await readable(page, '#ck-result', `${tw} partly in`, t);
      if (mobile) await tallEnough(page, `${tw} after admits`);
      await shot(page, `ck-manager-${label}-${t}`);
      check(errs.length === 0, `[${tw}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
      check(consoleErrs.length === 0, `[${tw}] no console errors ${JSON.stringify(consoleErrs.slice(0, 2))}`);
    });
  }
}

// ── 2. Finding a ticket by its code: the right body, each refusal in words ──────────────────
await section('2 find by code', async () => {
  const { page, errs } = await open(MANAGER, { dark: true });
  await typeCode(page, 'k7q 4m2');
  eq((await posts(page, 'ticket-lookup'))[0], { store: 'BL1', date: '2026-12-04', code: 'K7Q-4M2' }, '🛑 a typed code sends the store, the door\'s Friday and the code as K7Q-4M2, nothing else');
  eq(await page.inputValue('#ck-code'), '', 'and the box is emptied for the next one');
  await typeCode(page, 'K7Q');
  check(/6 letters and numbers/.test(await text(page, '#ck-find-msg')) && (await posts(page, 'ticket-lookup')).length === 1, 'half a code is refused on the page, nothing sent');
  await typeCode(page, '');
  check(/Type the code/.test(await text(page, '#ck-find-msg')) && (await posts(page, 'ticket-lookup')).length === 1, 'an empty box asks for the code, nothing sent');
  await page.fill('#ck-code', 'zzz-999'); await page.press('#ck-code', 'Enter'); await settle(page);
  eq((await posts(page, 'ticket-lookup')).pop(), { store: 'BL1', date: '2026-12-04', code: 'ZZZ-999' }, 'Enter finds too');
  check(/No ticket ZZZ-999 at Coliseum for Friday, December 4\./.test(await banner(page)) && await bannerTone(page) === 'bad', `404 NOT_FOUND says which code, store and Friday (${await banner(page)})`);
  await page.evaluate(() => { window.__fail['ticket-lookup'] = { status: 400, code: 'BAD_CODE', error: 'A code is 6 letters and numbers, like K7Q-4M2' }; });
  await typeCode(page, 'ABC-DEF');
  check(/A code is 6 letters and numbers, like K7Q-4M2/.test(await banner(page)), "400 BAD_CODE shows the server's words");
  await page.evaluate(() => { window.__fail['ticket-lookup'] = { status: 409, code: 'WRONG_STORE', error: 'This ticket is for another store', store: 'BL4' }; });
  await typeCode(page, 'DUP-2A3');
  eq(await banner(page), 'This ticket is for Dupont, not Coliseum.', '🛑 409 WRONG_STORE names the store, by name');
  check(!(await page.$('#ck-result .ck-name')), 'and shows no ticket');
  check(errs.length === 0, `find: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 3. Admitting: the count shown, the server's answer, never a retry ───────────────────────
await section('3 admit', async () => {
  const { page, errs } = await open(MANAGER, { dark: true });
  await typeCode(page, 'K7Q-4M2');
  const doors = (await calls(page, 'ticket-door')).length;
  await page.click('#ck-result [data-act="admit"][data-count="1"]'); await settle(page);
  eq((await posts(page, 'ticket-admit'))[0], { id: 2, count: 1, expectedAdmitted: 0 }, '🛑 Admit 1 sends the ticket, 1, and expectedAdmitted = the 0 the screen showed');
  eq(await banner(page), 'Checked in 1 person. 1 of 2 in; 1 more can still come.', 'a clear green confirmation');
  check(await bannerTone(page) === 'good', 'in green');
  eq(await cardButtons(page), ['Admit 1'], 'and the rest can still be admitted');
  check((await calls(page, 'ticket-door')).length === doors + 1, 'the list is fetched again');
  check(/1 of 2/.test(await rowText(page, 2)) && /Partly in/.test(await rowText(page, 2)), `and the row follows (${await rowText(page, 2)})`);
  eq(await page.$$eval('#ck-head .ck-tile-v', v => v.map(x => x.textContent)), ['6', '3', '3'], 'so do the counts');

  // STALE: another phone admitted the second person after this screen drew. The server's words, the ticket as it is.
  await page.evaluate(() => { const x = window.__st.orders.find(o => o.id === 2); x.admitted = 2; x.admittedBy = 'Kim'; x.admittedAt = '2026-12-04T13:41:00.000Z'; });
  await page.click('#ck-result [data-act="admit"]'); await settle(page);
  eq((await posts(page, 'ticket-admit'))[1], { id: 2, count: 1, expectedAdmitted: 1 }, 'the next Admit sends the 1 now shown');
  eq(await banner(page), 'Already checked in: 2 of 2. Last one in at 8:41 AM by Kim.', '🛑 409 ALREADY: the server\'s words in red, with when and who');
  check(await bannerTone(page) === 'bad', 'in red');
  eq(await cardButtons(page), [], 'the card is the server\'s ticket now (2 of 2), with nothing to press');
  check(/2 of 2/.test(await text(page, '#ck-result .ck-facts')), 'and says 2 of 2');
  await page.waitForTimeout(500);
  eq((await posts(page, 'ticket-admit')).length, 2, '🛑 and nothing was retried');

  await page.evaluate(() => { const x = window.__st.orders.find(o => o.id === 3); x.admitted = 0; });
  await typeCode(page, 'LRN-3X4');
  await page.evaluate(() => { const x = window.__st.orders.find(o => o.id === 3); x.admitted = 1; });
  await page.click('#ck-result [data-act="admit"][data-count="2"]'); await settle(page);
  eq((await posts(page, 'ticket-admit')).pop(), { id: 3, count: 2, expectedAdmitted: 0 }, 'Admit all 2 sends 2 and the 0 shown');
  eq(await banner(page), 'This ticket changed since you opened it.', "409 STALE: the server's words");
  eq(await cardButtons(page), ['Admit 1'], 'and the ticket as it is now (1 of 2), so the next press sends 1');

  // A row's Admit, for someone without their phone: one at a time, said under the row.
  await page.click(`${row(1)} [data-act="admit"]`); await settle(page);
  eq((await posts(page, 'ticket-admit')).pop(), { id: 1, count: 1, expectedAdmitted: 0 }, "a row's Admit sends 1 and the count the row showed");
  eq(await msgUnder(page, 1), 'Checked in 1 person. Everyone on this ticket is in.', 'and says so under the row');
  eq(await rowButtons(page, 1), [], 'the row has nothing left to admit');
  // Each 409 the worker can give, with the server's words and its ticket, under the row it came from. Lone Ranger's
  // row (1 of 2 in) is pressed each time; the list fetched after each refusal offers Admit again.
  for (const [code, error, extra] of [['RELEASED', 'This ticket was forfeited at the line-by time.', { releasedAt: '2026-12-04T13:46:00.000Z' }],
    ['NOT_TODAY', 'This ticket is for 2026-12-11, not today.', {}], ['NOT_ACTIVE', "This ticket isn't confirmed.", { status: 'cancelled' }],
    ['TOO_MANY', 'This ticket is for 2.', {}]]) {
    await page.evaluate(([c, e, x]) => {
      window.__fail['ticket-admit'] = { status: c === 'TOO_MANY' ? 400 : 409, code: c, error: e, item: { id: 3, status: 'confirmed', name: 'Lone Ranger', qty: 2,
        numbers: [30, 31], shortCode: 'LRN-3X4', admitted: 1, admittedAt: '2026-12-04T13:41:00.000Z', admittedBy: 'Sam', releasedAt: null, emailEnd: 'nger', ...x } };
    }, [code, error, extra]);
    const before = (await posts(page, 'ticket-admit')).length;
    await page.click(`${row(3)} [data-act="admit"]`); await settle(page);
    eq(await msgUnder(page, 3), error, `🛑 ${code} shows the server's words under the row`);
    eq((await posts(page, 'ticket-admit')).length, before + 1, `   sent once, never retried`);
  }
  await page.evaluate(() => { window.__fail['ticket-admit'] = { status: 403, code: 'NEED_PAGE_EDIT', error: 'Forbidden' }; });
  await page.click(`${row(3)} [data-act="admit"]`); await settle(page);
  eq(await msgUnder(page, 3), 'Your account can see the list and find tickets, but not check people in.', '403 NEED_PAGE_EDIT is said in words');
  check(errs.length === 0, `admit: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 4. What a found ticket says before anyone presses anything ─────────────────────────────
for (const dark of [false, true]) await section(`4 found states ${dark ? 'dark' : 'light'}`, async () => {
  const orders = JSON.parse(JSON.stringify(ORDERS));
  orders.find(o => o.id === 3).releasedAt = '2026-12-04T13:46:00.000Z';
  const { page, errs } = await open(MANAGER, { dark, orders, mode: 'late' });
  await page.fill('#ck-code', 'GNE-5Z6'); await page.click('#ck-find-btn'); await settle(page);
  check(/was cancelled/.test(await banner(page)) && await bannerTone(page) === 'bad', `NOT_ACTIVE: a cancelled reservation reads red (${await banner(page)})`);
  eq(await cardButtons(page), [], 'with no Admit');
  await typeCode(page, 'LRN-3X4');
  eq(await banner(page), 'Forfeited at 8:46 AM: not in line by 8:45 AM.', 'RELEASED: when it was forfeited, in red');
  eq(await cardButtons(page), ['Restore ticket'], 'a manager (canRestore) is offered Restore, and no Admit');
  check(/Forfeited/.test(await rowText(page, 3)), 'the row reads Forfeited');
  eq(await rowButtons(page, 3), ['Restore'], 'and offers Restore');
  eq(await page.$$eval('#ck-head .ck-tile-l', l => l.map(x => x.textContent)), ['Reserved', 'Checked in', 'Not in yet', 'Forfeited'], 'a Forfeited tile appears once any ticket is');
  await readable(page, '#page-bin-checkin', `forfeited ${dark ? 'dark' : 'light'}`, dark ? 'dark' : 'light');
  await shot(page, `ck-forfeited-${dark ? 'dark' : 'light'}`);
  check(errs.length === 0, `found states: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 5. The camera: only a ticket's own QR text, then the lookup; stopped with the page ───────
await section('5 shape check', async () => {
  const { page } = await open(MANAGER, { dark: true, go: false });
  const ok = await page.evaluate(() => [window.ckTicketQr('BLT1:BL1:2026-12-04:K7Q-4M2'), window.ckTicketQr('BLT1:BL16:2026-12-11:ABC-2D2')]);
  eq(ok, [{ store: 'BL1', date: '2026-12-04', code: 'K7Q-4M2' }, { store: 'BL16', date: '2026-12-11', code: 'ABC-2D2' }], 'a ticket\'s QR text is read as its store, Friday and code');
  const T = 'A'.repeat(43);
  const NO = [`https://bargainlane.com/ticket/${T}`, `https://bargainlane-site.x.workers.dev/ticket/${T}`, 'BLT1:BL1:2026-12-04:K7Q4M2', 'blt1:BL1:2026-12-04:K7Q-4M2',
    'BLT2:BL1:2026-12-04:K7Q-4M2', 'BLT1:BL123:2026-12-04:K7Q-4M2', 'BLT1:XX1:2026-12-04:K7Q-4M2', 'BLT1:BL1:2026-12-4:K7Q-4M2', 'BLT1:BL1:2026-12-04:K7Q-4M2 ',
    ' BLT1:BL1:2026-12-04:K7Q-4M2', 'BLT1:BL1:2026-12-04:K7Q-4M2\n', 'BLT1:BL1:2026-12-04:K7Q-4M2:x', 'BLT1:BL1:2026-12-04:K7O-4M2', 'BLT1:BL1:2026-12-04:K7Q-4M1',
    'BLT1:BL1:2026-12-04:k7q-4m2', 'BLT1:BL1:2026-12-04:K7Q-4M2?x=1', 'https://evil.example/BLT1:BL1:2026-12-04:K7Q-4M2', 'BL-50038-1_5', '', null, 42];
  const got = await page.evaluate(no => no.map(x => window.ckTicketQr(x)), NO);
  eq(got.filter(x => x !== null).length, 0, `🛑 ${NO.length} other texts are refused: the old ticket URL, its test-site form, a missing dash, a lowercase prefix, BLT2, a 3-digit store, another prefix, a short date, a space either side, a newline, an extra field, O and 1 in the code, lowercase code, a query, a URL around it, a shelf sticker, empty, null, a number`);
});

await section('5 camera', async () => {
  const { page, errs } = await open(MANAGER, { dark: true, width: 390, height: 844, mobile: true });
  // The decoder answers what the test says: someone else's QR first, then our ticket. The loop, the camera, the stop
  // and the lookup are all the page's own.
  await page.evaluate(() => {
    window.__reads = ['https://example.com/promo', 'BL-50038-1_5', 'https://bargainlane.com/ticket/' + 'A'.repeat(43), 'BLT1:BL1:2026-12-04:K7Q-4M2'];
    window.__decodes = 0;
    window.jsQR = () => { window.__decodes++; const r = window.__reads; return { data: r.length > 1 ? r.shift() : r[0] }; };
  });
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => window.__posts.some(p => p.action === 'ticket-lookup'), null, { timeout: 8000 });
  await settle(page);
  check(await page.evaluate(() => window.__decodes) >= 4, `🛑 three foreign QRs (a promo, a shelf sticker, the old ticket URL) were read and skipped, and the scanner kept looking (${await page.evaluate(() => window.__decodes)} reads)`);
  eq(await posts(page, 'ticket-lookup'), [{ store: 'BL1', date: '2026-12-04', code: 'K7Q-4M2' }], '🛑 a ticket QR looks up its store, Friday and code, once');
  check(/Pat Smith/.test(await text(page, '#ck-result .ck-name')), 'and the card shows the ticket');
  check(await page.evaluate(() => document.getElementById('ck-scanbox').hidden && !document.getElementById('ck-video').srcObject
    && document.getElementById('ck-scan-lbl').textContent === 'Scan ticket'), 'the camera stopped on the match');
  check(await page.evaluate(() => window.__vibrated) === 1, 'and the phone buzzed once');
  // Another store's ticket: said at once, no request.
  const n = (await posts(page, 'ticket-lookup')).length;
  await page.evaluate(() => { window.__reads = ['BLT1:BL4:2026-12-04:DUP-2A3']; });
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => /Dupont/.test(document.getElementById('ck-result').textContent), null, { timeout: 8000 });
  eq(await banner(page), 'This ticket is for Dupont, not Coliseum.', "🛑 a Dupont ticket's QR at Coliseum names Dupont");
  eq((await posts(page, 'ticket-lookup')).length, n, '🛑 without any request');
  // Next Friday's ticket: looked up with ITS Friday, and the answer says it isn't today.
  await page.evaluate(() => { window.__st.orders.find(o => o.id === 6).date = '2026-12-11'; window.__reads = ['BLT1:BL1:2026-12-11:NXT-8W9']; });
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => /Next Week/.test(document.getElementById('ck-result').textContent), null, { timeout: 8000 });
  eq((await posts(page, 'ticket-lookup')).pop(), { store: 'BL1', date: '2026-12-11', code: 'NXT-8W9' }, 'a QR for another Friday is looked up with its own date');
  eq([await banner(page), await bannerTone(page)], ['This ticket is for Friday, December 11. Check-in opens that morning.', 'info'],
    'a good ticket for a Friday still to come reads blue, not red (Brian, 2026-12-09)');
  eq(await cardButtons(page), [], 'with no Admit');
  // A Friday gone by is a real problem: red.
  await page.evaluate(() => { window.__st.orders.find(o => o.id === 6).date = '2026-11-27'; window.__reads = ['BLT1:BL1:2026-11-27:NXT-8W9']; });
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => /November 27/.test(document.getElementById('ck-result').textContent), null, { timeout: 8000 });
  eq([await banner(page), await bannerTone(page)], ['This ticket was for Friday, November 27, which has passed.', 'bad'], 'a ticket for a Friday gone by reads red');
  eq(await cardButtons(page), [], 'with no Admit either');
  // Leaving the page, and the app going to the background, end the camera.
  await page.evaluate(() => { window.__reads = [null]; window.jsQR = () => null; });
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => !document.getElementById('ck-scanbox').hidden, null, { timeout: 8000 });
  const t0 = await page.evaluate(() => { window.__track = document.getElementById('ck-video').srcObject.getVideoTracks()[0]; return window.__track.readyState; });
  await page.evaluate(() => window.navigateToPage('submit-photos')); await settle(page);
  eq([t0, await page.evaluate(() => window.__track.readyState)], ['live', 'ended'], '🛑 leaving the page stops the camera');
  await openCK(page);
  await page.click('#ck-scan-btn');
  await page.waitForFunction(() => !document.getElementById('ck-scanbox').hidden, null, { timeout: 8000 });
  await page.evaluate(() => { window.__track = document.getElementById('ck-video').srcObject.getVideoTracks()[0];
    Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await settle(page);
  check(await page.evaluate(() => window.__track.readyState === 'ended' && document.getElementById('ck-scanbox').hidden), '🛑 the app going to the background stops it too');
  check(/background/.test(await text(page, '#ck-find-msg')), `and says why (${await text(page, '#ck-find-msg')})`);
  check(errs.length === 0, `camera: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 6. Release and Restore: only when offered, always asked first ─────────────────────────────
await section('6 release', async () => {
  const early = await open(MANAGER, { dark: true });
  check(await early.page.evaluate(() => document.getElementById('ck-release').hidden), 'before 8:45 there is no Release (canRelease false)');
  const { page, errs } = await open(MANAGER, { dark: false, mode: 'late' });
  check(/Release forfeits the tickets of the 4 people not in/.test(await text(page, '#ck-list-status')), `after 8:45 the list says what Release does (${await text(page, '#ck-list-status')})`);
  await page.click('#ck-release');
  const q = await answer(page, 'Cancel');
  check(/Release 4 people not in line\? Their tickets are forfeited\./.test(q), `🛑 Release asks first, in the app's own dialog (${q.slice(0, 80)})`);
  eq(await posts(page, 'ticket-release'), [], 'Cancel sends nothing');
  await page.click('#ck-release');
  await answer(page, 'Release');
  eq(await posts(page, 'ticket-release'), [{ store: 'BL1', date: '2026-12-04' }], 'Release sends the store and the Friday');
  check(/Released 3 tickets\./.test(await text(page, '#ck-head .ck-msg')), `and says how many (${await text(page, '#ck-head .ck-msg')})`);
  eq(await page.$$eval('#ck-rows tbody tr[data-id] .ck-chip', cs => cs.map(c => c.textContent)), ['Forfeited', 'In', 'Forfeited', 'Forfeited'], 'the list, fetched again, reads Forfeited');
  check(await page.evaluate(() => document.getElementById('ck-release').hidden), 'and Release is gone (nothing left to release)');
  eq(await page.$$eval('#ck-head .ck-tile', ts => ts.map(x => [x.querySelector('.ck-tile-l').textContent, x.querySelector('.ck-tile-v').textContent])),
    [['Reserved', '6'], ['Checked in', '2'], ['Not in yet', '0'], ['Forfeited', '3']], 'with a Forfeited tile');
  // Restore one: asked first, sent, the ticket back.
  await page.click(`${row(2)} [data-act="restore"]`);
  const rq = await answer(page, 'Cancel');
  check(/Restore this ticket\? It was forfeited at 8:50 AM\./.test(rq), `🛑 Restore asks first (${rq.slice(0, 70)})`);
  eq(await posts(page, 'ticket-unrelease'), [], 'Cancel sends nothing');
  await page.click(`${row(2)} [data-act="restore"]`);
  await answer(page, 'Restore');
  eq(await posts(page, 'ticket-unrelease'), [{ id: 2 }], 'Restore sends the ticket id only');
  check(/Restored/.test(await msgUnder(page, 2)) && /Not in/.test(await rowText(page, 2)), `and the row can be admitted again (${await rowText(page, 2)})`);
  eq(await rowButtons(page, 2), ['Admit 1'], 'with Admit back');
  await page.evaluate(() => { window.__fail['ticket-unrelease'] = { status: 409, code: 'NOT_RELEASED', error: "This ticket isn't released." }; });
  await page.click(`${row(1)} [data-act="restore"]`); await answer(page, 'Restore');
  eq(await msgUnder(page, 1), "This ticket isn't released.", "409 NOT_RELEASED shows the server's words");
  // The worker's own refusal of Release, in its words.
  await page.evaluate(() => { const x = window.__st.orders.find(o => o.id === 2); x.releasedAt = null; window.__fail['ticket-release'] = { status: 409, code: 'TOO_EARLY', error: 'Not before 8:45 AM.' }; });
  await page.evaluate(() => window.navigateToPage('submit-photos')); await openCK(page);
  check(!(await page.evaluate(() => document.getElementById('ck-release').hidden)), 'Release is back with someone not in');
  await page.click('#ck-release'); await answer(page, 'Release');
  eq(await text(page, '#ck-head .ck-msg'), 'Not before 8:45 AM.', "409 TOO_EARLY shows the server's words");
  check(errs.length === 0 && early.errs.length === 0, `release: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 7. Who sees it ────────────────────────────────────────────────────────────────────────────
await section('7 associate, view grant', async () => {
  const { page, errs } = await open(VIEWER, { dark: true, width: 390, height: 844, mobile: true, mode: 'late', go: false });
  check(await page.evaluate(() => !document.getElementById('nav-bin-checkin').classList.contains('hidden')
    && !document.getElementById('nav-website-group').classList.contains('hidden')), 'an associate given Check in (view) has it, in the Website group');
  check(await page.evaluate(() => ['nav-bin-tickets', 'nav-bin-preview', 'nav-home-slides'].every(id => document.getElementById(id).classList.contains('hidden'))), 'and nothing else in Website');
  eq(await visiblePages(page), ['page-bin-checkin'], 'their only page is their front door');
  await page.click('#bn-menu'); await settle(page);
  const web = await page.evaluate(() => [...document.querySelectorAll('#menu-list [data-menu-sec]')].filter(s => !s.hidden && s.querySelector('h2').textContent === 'Website')
    .map(s => [...s.querySelectorAll('.menu-row[data-page]')].map(r => r.dataset.page))[0] || null);
  eq(web, ['bin-checkin'], "their phone Menu lists it under Website");
  await page.click('#menu-list .menu-row[data-page="bin-checkin"]'); await page.waitForTimeout(700);
  eq(await visiblePages(page), ['page-bin-checkin'], 'and its row opens the page');
  eq(await page.$$eval('#ck-rows tbody tr[data-id]', r => r.length), 4, 'they see the list');
  eq(await allRowButtons(page), [], '🛑 with no Admit on any row');
  check(await page.$$eval('#ck-rows th', th => th.length) === 5, 'and no Admit column');
  check(await page.evaluate(() => document.getElementById('ck-release').hidden), '🛑 and no Release, even after 8:45');
  await typeCode(page, 'K7Q-4M2');
  check(/Pat Smith/.test(await text(page, '#ck-result .ck-name')), 'they can find a ticket');
  eq(await cardButtons(page), [], '🛑 but the card offers no Admit');
  await tallEnough(page, 'view grant');
  await readable(page, '#page-bin-checkin', 'view grant dark', 'dark');
  check(errs.length === 0, `view grant: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});
await section('7 associate, edit grant', async () => {
  const { page, errs } = await open(DOOR, { dark: false, width: 390, height: 844, mobile: true, mode: 'late' });
  eq(await allRowButtons(page), ['Admit', 'Admit 1', 'Admit'], 'an associate given Check in (edit) has Admit');
  await typeCode(page, 'K7Q-4M2');
  await page.click('#ck-result [data-act="admit"][data-count="2"]'); await settle(page);
  eq((await posts(page, 'ticket-admit'))[0], { id: 2, count: 2, expectedAdmitted: 0 }, 'and admits');
  eq(await banner(page), 'Checked in 2 people. Everyone on this ticket is in.', 'with the green confirmation');
  check(await page.evaluate(() => document.getElementById('ck-release').hidden), 'Release stays a manager\'s (canRelease false for staff)');
  check(!(await page.$('[data-act="restore"]')), 'and so does Restore');
  check(errs.length === 0, `edit grant: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});
await section('7 who else', async () => {
  for (const [who, name] of [[DUMPER, 'an associate without the page'], [SB_MANAGER, 'a South Bend manager']]) {
    const { page } = await open(who, { dark: true, go: false });
    check(await page.evaluate(() => document.getElementById('nav-bin-checkin').classList.contains('hidden')), `🛑 ${name} has no Check in`);
    await openCK(page);
    check(!(await visiblePages(page)).includes('page-bin-checkin'), '🛑 and the router refuses them the page');
    eq(await calls(page, 'ticket-door'), [], '   and nothing is fetched');
  }
  const { page } = await open(ADMIN, { dark: true, go: false });
  eq(await page.$$eval('#nav-website-sub .nav-subitem', n => n.filter(x => !x.classList.contains('hidden')).map(x => x.dataset.page)),
    ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'bin-tickets', 'bin-checkin'], 'an admin has it, last in Website');
  check(await page.evaluate(() => window.navBusinessAudit().length === 0), 'every nav id, Check in included, is classified for the business switch');
  await openCK(page);
  check(await page.$('#ck-store') !== null, 'an admin with two ticket stores gets a store picker');
  eq(await page.$$eval('#ck-store option', o => o.map(x => [x.value, x.textContent])), [['BL1', 'Coliseum'], ['BL4', 'Dupont']], 'naming them');
  await page.selectOption('#ck-store', 'BL4'); await settle(page);
  check((await calls(page, 'ticket-door')).includes('ticket-door:BL4'), 'picking Dupont fetches its list');
  eq(await text(page, '#ck-sub'), 'Dupont · Friday, December 4 · line by 8:45 AM · check-in closes 9:00 AM', 'and the subtitle follows');
  eq(await page.$$eval('#ck-rows tbody tr[data-id]', r => r.map(x => x.dataset.id)), ['7'], 'with its tickets');
});

// ── 8. Not the Friday yet, empty, not migrated, failed ──────────────────────────────────────
for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';
  await section(`8 thursday ${t}`, async () => {
    const { page, errs } = await open(MANAGER, { dark, width: 390, height: 844, mobile: true, mode: 'thursday' });
    eq(await text(page, '#ck-head .ck-status'), 'Next sale: Dec 4 — check-in opens that morning. The list can be printed now.', `[${t}] the night before, the page says when check-in opens`);
    eq(await allRowButtons(page), [], `[${t}] no Admit before the Friday`);
    check(!(await page.evaluate(() => document.getElementById('ck-print-btn').disabled)), `[${t}] Print list is ready`);
    await noSideways(page, `thursday ${t}`);
    await readable(page, '#page-bin-checkin', `thursday ${t}`, t);
    check(errs.length === 0, `[${t}] thursday: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
  // Friday, but this week's sale was moved to Saturday (2026-12-24).
  await section(`8 moved ${t}`, async () => {
    const { page, errs } = await open(MANAGER, { dark, width: 390, height: 844, mobile: true, mode: 'moved' });
    eq(await text(page, '#ck-head .ck-status'), 'Next sale: Dec 5 — check-in opens that morning. The list can be printed now.', `[${t}] a sale moved to Saturday isn't called next Friday`);
    check(/Saturday, December 5/.test(await text(page, '#ck-sub')), `[${t}] and the subtitle says Saturday`);
    check(!/friday/i.test(await text(page, '#ck-head')), `[${t}] with no Friday left in the header`);
    eq(await allRowButtons(page), [], `[${t}] and no Admit on the Friday`);
    await noSideways(page, `moved ${t}`);
    await readable(page, '#page-bin-checkin', `moved ${t}`, t);
    check(errs.length === 0, `[${t}] moved: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
  await section(`8 empty ${t}`, async () => {
    const { page } = await open(ASSOC({ 'bin-checkin': 'edit' }), { dark, width: 390, height: 844, mobile: true, go: false });
    await page.evaluate(() => { window.__st.on = []; }); await openCK(page);
    eq(await text(page, '#ck-head .ck-empty'), 'No store you work at has bin tickets turned on. When one does, its list shows here.', `[${t}] no store with tickets says so`);
    check(await page.evaluate(() => document.getElementById('ck-find').hidden && document.getElementById('ck-list').hidden), `[${t}] with no scanner or list under it`);
    await readable(page, '#page-bin-checkin', `empty ${t}`, t);
  });
  await section(`8 not migrated ${t}`, async () => {
    const { page } = await open(MANAGER, { dark, mode: 'not-migrated' });
    eq(await text(page, '#ck-head .ck-empty'), "Bin tickets aren't set up on the server yet.", `[${t}] 503 NOT_MIGRATED says it plainly, as a fact`);
    check(!(await page.$('#ck-head [data-act="retry"]')), `[${t}] with no Retry`);
    await readable(page, '#page-bin-checkin', `not migrated ${t}`, t);
  });
}
await section('8 failed load', async () => {
  const { page } = await open(MANAGER, { dark: true, go: false });
  await page.evaluate(() => { window.__fail['ticket-door'] = { status: 500, error: 'D1 is having a moment' }; });
  await openCK(page);
  check(/Couldn't load the door list\. D1 is having a moment/.test(await text(page, '#ck-head .ck-err')), "a failure shows the server's words, with Retry");
  await readable(page, '#page-bin-checkin', 'failed', 'dark');
  await page.click('#ck-head [data-act="retry"]'); await settle(page);
  eq(await page.$$eval('#ck-rows tbody tr[data-id]', r => r.length), 4, 'and Retry loads the list');
  await page.evaluate(() => { window.__fail['ticket-door'] = { status: 403, code: 'NEED_PAGE_VIEW', error: 'Forbidden' }; });
  await page.evaluate(() => window.navigateToPage('submit-photos')); await openCK(page);
  check(/doesn't have the Check in page/.test(await text(page, '#ck-head .ck-err')), '403 NEED_PAGE_VIEW is said in words');
});

// ── 9. The filter, and the printed list ─────────────────────────────────────────────────────
await section('9 filter', async () => {
  const { page } = await open(MANAGER, { dark: true });
  const ids = () => page.$$eval('#ck-rows tbody tr[data-id]', r => r.map(x => x.dataset.id));
  for (const [q, want] of [['pat', ['2']], ['SMITH', ['2']], ['k7q', ['2']], ['k7q-4m', ['2']], ['30', ['3']], ['#7', ['4']], ['nger', ['3']], ['', ['1', '4', '2', '3']]]) {
    await page.fill('#ck-filter', q); await settle(page);
    eq(await ids(), want, `filter "${q}" → ${want.join(', ')}`);
  }
  await page.fill('#ck-filter', 'nobody'); await settle(page);
  check(/No ticket matches/.test(await text(page, '#ck-rows')) && /0 of 4 tickets match/.test(await text(page, '#ck-list-status')), 'no match says so, and how many were searched');
  await page.fill('#ck-filter', 'pa');
  check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'ck-filter'), 'the box keeps focus while the rows redraw');
});
await section('9 print', async () => {
  const { page, errs } = await open(MANAGER, { dark: true, orders: [...ORDERS, ...BIG.map(o => ({ ...o }))] });
  await page.click('#ck-print-btn'); await settle(page);
  check(await page.evaluate(() => window.__printed === 1 && document.documentElement.classList.contains('printing-checkin')), 'Print list prints, with only the list marked to print');
  const nums = await page.$$eval('#ck-print tbody tr', r => r.map(x => Number(x.children[1].textContent.split(',')[0])));
  check(nums.length === 44 && nums.every((n, i) => i === 0 || n >= nums[i - 1]), `one row per ticket (${nums.length}), sorted by number`);
  check(await page.$$eval('#ck-print tbody tr', r => r.every(x => x.querySelector('.ckp-tick'))), 'each with an empty tick box');
  check(/Bin tickets · Coliseum/.test(await text(page, '#ck-print .ckp-brand')) && /Friday, December 4 · in line by 8:45 AM/.test(await text(page, '#ck-print .ckp-sub')), 'headed with the store, the Friday and the line-by time');
  const pdf = await page.pdf({ format: 'Letter', preferCSSPageSize: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  eq(pages, 1, `🛑 44 tickets print on one Letter page (${pdf.length} bytes)`);
  // The control (lesson 2026-12-09, rule 2): the same count on a list that cannot fit must say more than one page.
  await page.evaluate(() => { for (let i = 0; i < 80; i++) window.__st.orders.push({ id: 500 + i, store: 'BL1', date: '2026-12-04', status: 'confirmed',
    name: 'Extra ' + i, qty: 1, numbers: [200 + i], shortCode: 'XTR-2' + 'ABCDEFGH'[i % 8] + '3', admitted: 0, admittedAt: null, admittedBy: null, releasedAt: null, emailEnd: null }); });
  await page.evaluate(() => window.navigateToPage('submit-photos')); await openCK(page);
  await page.click('#ck-print-btn'); await settle(page);
  const pdf2 = await page.pdf({ format: 'Letter', preferCSSPageSize: true });
  const pages2 = (pdf2.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  check(pages2 >= 2, `   control: 124 tickets count as more than one page (${pages2}), so the page count above is real`);
  await page.emulateMedia({ media: 'print' }); await page.waitForTimeout(300);
  eq(await page.evaluate(() => [...document.body.children].filter(e => getComputedStyle(e).display !== 'none').map(e => e.id)), ['ck-print'], 'in print, the list is the only thing shown');
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => window.navigateToPage('submit-photos')); await settle(page);
  check(await page.evaluate(() => !document.documentElement.classList.contains('printing-checkin') && !document.getElementById('ck-print').children.length), 'leaving the page clears it, so a dashboard print is untouched');
  check(errs.length === 0, `print: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 10. Hostile server strings render as text ───────────────────────────────────────────────
await section('10 escaping', async () => {
  const H = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  const evil = JSON.parse(JSON.stringify(ORDERS));
  Object.assign(evil[1], { name: H, emailEnd: '"><b', admittedBy: H });
  Object.assign(evil[0], { name: 'x" data-pwned="1', shortCode: 'ABC-2D2' });
  Object.assign(evil[2], { admittedBy: `x' data-pwned='1` });
  Object.assign(evil[3], { id: '4" data-pwned="1', admitted: '1" data-pwned="1' });   // even a field that should be a number
  const { page, errs } = await open(SUPER, { dark: true, orders: evil, mode: 'late' });
  await typeCode(page, 'K7Q-4M2');
  await page.evaluate(h => { window.__fail['ticket-admit'] = { status: 409, code: 'STALE', error: h }; }, H);
  await page.click('#ck-result [data-act="admit"][data-count="1"]'); await settle(page);
  await typeCode(page, 'LRN-3X4');
  await page.click('#ck-print-btn'); await settle(page);
  await page.click(`${row(1)} [data-act="admit"]`); await settle(page);
  check(await page.evaluate(() => window.__xss === undefined), '🛑 no hostile handler ran');
  eq(await page.$$eval('#page-bin-checkin img, #ck-print img', i => i.length), 0, '🛑 no <img> was made from a server string');
  check(!(await page.$('[data-pwned]')), '🛑 a quote in a server string cannot add an attribute');
  check((await text(page, '#ck-rows')).includes('<img src=x onerror='), 'a name carrying markup is shown as text');
  check((await text(page, '#ck-print')).includes('<img src=x onerror='), 'on paper too');
  check((await banner(page)).includes("by x' data-pwned='1"), "a checked-in-by carrying quotes is shown as text");
  check(errs.length === 0, `escaping: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 11. The page's <style> styles only the page ─────────────────────────────────────────────
await section('11 scoped style', async () => {
  const { page } = await open(ADMIN, { dark: true, go: false });
  const r = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('#page-bin-checkin style')].map(s => s.sheet);
    const loose = [];
    let n = 0;
    const walk = rules => { for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules); continue; }
      if (!rule.selectorText) continue;
      for (const sel of rule.selectorText.split(',')) { n++; if (!/^\s*(\.dark |html[.\w-]* )?#page-bin-checkin\b/.test(sel)) loose.push(sel.trim()); }
    } };
    sheets.forEach(s => walk(s.cssRules));
    return { sheets: sheets.length, n, loose };
  });
  check(r.sheets === 1 && r.n > 60 && r.loose.length === 0, `🛑 every selector in the page's <style> starts at #page-bin-checkin (${r.n} selectors, loose: ${JSON.stringify(r.loose.slice(0, 4))})`);
  const leak = await page.evaluate(() => { const d = document.createElement('div'); d.className = 'ck-panel ck-chip ck-btn ck-banner ck-tile'; document.body.appendChild(d);
    const cs = getComputedStyle(d); const out = [cs.borderRadius, cs.paddingLeft, cs.borderTopWidth, cs.backgroundColor]; d.remove(); return out; });
  eq(leak, ['0px', '0px', '0px', 'rgba(0, 0, 0, 0)'], "a ck-* class outside the page gets none of the page's rules");
});

// ── 12. Answers out of order, and what the second review found (2026-12-09) ──
// A slow answer must never put an old count back, wipe the next ticket's message, or leave another store's list to print.
const slow = (page, action, ms, which = 1) => page.evaluate(([action, ms, which]) => {
  const f = window.fetch; let n = 0;
  window.fetch = async (u, o) => {
    const a = new URL(String(u), location.href).searchParams.get('action');
    const r = await f(u, o);   // the server's answer is decided NOW
    if (a === action && ++n === which) await new Promise(z => setTimeout(z, ms));
    return r;
  };
}, [action, ms, which]);
await section('12 races', async () => {
  // An older list refresh landing after a newer admit (the first refresh slow).
  {
    const { page, errs } = await open(MANAGER, { dark: true });
    await typeCode(page, 'K7Q-4M2');
    await slow(page, 'ticket-door', 1500);
    await page.click('#ck-result [data-act="admit"][data-count="1"]'); await page.waitForTimeout(250);
    await page.click('#ck-result [data-act="admit"]'); await page.waitForTimeout(1900);
    const server = await page.evaluate(() => window.__st.orders.find(o => o.id === 2).admitted);
    eq([server, await page.$$eval('#ck-result [data-act="admit"]', b => b.length)], [2, 0], '🛑 a slow old refresh doesn\'t put the old count back: 2 of 2 in, no Admit left on the card');
    const facts = await text(page, '#ck-result'), rowNow = await rowText(page, 2);
    check(/2 of 2/.test(facts) && /In 2 of 2/.test(rowNow), `card and row both say 2 of 2 (${facts.slice(0, 80)} | ${rowNow})`);
    check(errs.length === 0, `no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  }
  // Admit, then the next person's code before the admit answers: the next card's message stays; the admit is said on its row.
  {
    const { page } = await open(MANAGER, { dark: true });
    await typeCode(page, 'K7Q-4M2');
    await slow(page, 'ticket-admit', 1200);
    await page.click('#ck-result [data-act="admit"][data-count="1"]'); await page.waitForTimeout(100);
    await page.fill('#ck-code', 'ZZZ-999'); await page.click('#ck-find-btn'); await page.waitForTimeout(1600);
    check(/No ticket ZZZ-999/.test(await banner(page)), `🛑 the newer "No ticket ZZZ-999" stays after the late admit answers (${await banner(page)})`);
    check(/Checked in 1 person/.test(await msgUnder(page, 2)), `and the admit's own answer is said under its row (${await msgUnder(page, 2)})`);
  }
  // Switching store while an admit is on its way: refused until it answers.
  {
    const { page } = await open(ADMIN, { dark: true });
    await typeCode(page, 'K7Q-4M2');
    await slow(page, 'ticket-admit', 1000);
    await page.click('#ck-result [data-act="admit"][data-count="1"]'); await page.waitForTimeout(100);
    await page.selectOption('#ck-store', 'BL4'); await page.waitForTimeout(200);
    eq(await page.evaluate(() => document.getElementById('ck-store').value), 'BL1', '🛑 no store switch while an admit is on its way (the picker goes back)');
    await page.waitForTimeout(1200);
    check(/Checked in 1 person/.test(await text(page, '#ck-result')), 'and the admit\'s answer is shown');
  }
  // Print, then another store: nothing of the first store's list is left ready to print.
  {
    const { page } = await open(ADMIN, { dark: true });
    await page.click('#ck-print-btn'); await settle(page);
    await page.selectOption('#ck-store', 'BL4'); await settle(page);
    eq(await page.evaluate(() => [document.documentElement.classList.contains('printing-checkin'), document.getElementById('ck-print').childElementCount]),
      [false, 0], '🛑 after Print list, another store leaves nothing of the first list to print');
  }
  // Coming back to the app refreshes the list (admits on another phone show).
  {
    const { page } = await open(MANAGER, { dark: true });
    await page.evaluate(() => { const o = window.__st.orders.find(x => x.id === 2); o.admitted = 2; });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await settle(page);
    check(/In 2 of 2/.test(await rowText(page, 2)), `coming back to the app shows another phone's admits (${await rowText(page, 2)})`);
  }
  // The paper list: numbers, names and people; no codes, no email letters.
  {
    const { page } = await open(MANAGER, { dark: false });
    await page.click('#ck-print-btn'); await settle(page);
    const paper = await text(page, '#ck-print');
    check(!/K7Q-4M2|ABC-2D2|LRN-3X4|DDN-7Y8/.test(paper) && !/[…@]/.test(paper) && /Pat Smith/.test(paper),
      '🛑 the printed list has names and numbers, but no codes and no email letters (a photo of it can\'t make QR codes)');
  }
  // A QR in the right shape with a day that doesn't exist isn't one of ours.
  {
    const { page } = await open(MANAGER, { dark: true });
    eq(await page.evaluate(() => [window.ckTicketQr('BLT1:BL1:2026-02-31:K7Q-4M2'), window.ckTicketQr('BLT1:BL1:2026-13-01:K7Q-4M2')]), [null, null],
      'a QR dated February 31st (or month 13) is refused like any foreign QR');
  }
});

// ── 13. Check-in closes at 9:00 AM (migration-115; Brian, 2026-12-17: a hard stop, managers included) ──
await section('13 check-in closes', async () => {
  for (const dark of [false, true]) {
    const tw = dark ? 'dark' : 'light';
    const { page, errs } = await open(MANAGER, { dark, width: 390, height: 900, mobile: true, mode: 'closed' });
    await page.waitForSelector('#ck-rows tr[data-id]', { timeout: 8000 });
    check(/Check-in closed at 9:00 AM: nobody else can be checked in\./.test(await text(page, '#ck-list-status')), `[${tw}] 9:05: the list says check-in closed at 9:00 AM`);
    eq(await page.$$eval('#ck-rows button', bs => bs.map(x => x.textContent.trim())), [], `[${tw}] 🛑 no Admit or Restore on any row`);
    await page.fill('#ck-code', 'K7Q-4M2'); await page.press('#ck-code', 'Enter'); await page.waitForTimeout(500);
    eq(await banner(page), 'Check-in closed at 9:00 AM. Nobody else can be checked in.', `[${tw}] a found ticket says so, in red`);
    eq(await cardButtons(page), [], `[${tw}] 🛑 and offers no Admit`);
    eq(errs, [], `[${tw}] no page errors`);
  }
  // The server last said open, but its close time has passed: the page goes by the time.
  const { page } = await open(MANAGER, { dark: false, width: 390, height: 900, mobile: true, mode: 'staleclose' });
  await page.waitForSelector('#ck-rows tr[data-id]', { timeout: 8000 });
  eq(await page.$$eval('#ck-rows button', bs => bs.map(x => x.textContent.trim())), [], '🛑 a stale "open" past its close time shows no Admit');
  // Before the close (8:20 AM), the same ticket can be admitted, as everywhere above.
  const { page: early } = await open(MANAGER, { dark: false, width: 390, height: 900, mobile: true });
  await early.fill('#ck-code', 'K7Q-4M2'); await early.press('#ck-code', 'Enter'); await early.waitForTimeout(500);
  check((await cardButtons(early)).some(x => /Admit/.test(x)), 'at 8:20 the card offers Admit');
});

await b.close(); srv.close();
const failed = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  ✗  '} ${m}`);
console.log('\nlowest contrast measured, by theme and kind:');
for (const k of Object.keys(lowest).sort()) console.log(`  ${k.padEnd(14)} ${lowest[k]}:1`);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
