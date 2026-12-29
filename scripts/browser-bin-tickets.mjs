// Hub › Website › Bin Tickets (slice T1 of docs/plans/bin-tickets.md), driven in a REAL BROWSER against
// a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-bin-tickets.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-bin-tickets.mjs proves the worker: who may change what, the windows, revisions, BELOW_TAKEN. It
// cannot see that the page sends the revision it showed, offers nothing on a Friday that can't change,
// hides the settings from a manager, says a refusal next to the Friday it refused, survives a server
// without migration-107, keeps a hostile server string as text, keeps its <style> to itself, fits a
// 390 px phone, or reads in both themes. That is here.
//
// 🛑 THE APP'S THEME IS A `.dark` CLASS FROM localStorage — set, then ASSERTED before measuring. Contrast
// is computed from getComputedStyle against the composited ground, never judged from a screenshot, and
// never against the local tailwind.css (dist/ is built fresh by build.sh, with its dark: variants).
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
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [];
const check = (c, m) => { results.push([!!c, m]); };
const eq = (got, want, m) => { const same = JSON.stringify(got) === JSON.stringify(want); check(same, `${m}${same ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`); };

// ── Fixtures: what handleTicketAction answers (shapes from ticketLoad / ticketSettingsView) ──
// Eastern is UTC-5 in December: Thu Dec 3 00:00 EST = 05:00Z, Fri Dec 4 08:30 EST = 13:30Z.
const F = (date, state, extra = {}) => {
  const fri = new Date(date + 'T00:00:00Z');
  const thu = new Date(fri.getTime() - 864e5).toISOString().slice(0, 10);
  const f = { date, id: null, capacity: 60, maxPerOrder: 4, lineBy: '08:45', status: 'on_sale',
    salesOpenAt: `${thu}T05:00:00.000Z`, salesCloseAt: `${date}T13:30:00.000Z`, revision: 0, held: 0, confirmed: 0, admitted: 0, ...extra };
  f.taken = f.held + f.confirmed; f.left = Math.max(0, f.capacity - f.taken); f.state = state;
  return f;
};
const SET = (extra = {}) => ({ enabled: true, capacity: 60, maxPerOrder: 4, opensDaysBefore: 1, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: null, couponCode: null,
  revision: 3, updatedBy: 'brian@bargainlane.com', updatedAt: '2026-12-01T20:15:00.000Z', ...extra });
const DEFAULTS = { enabled: false, capacity: 0, maxPerOrder: 2, opensDaysBefore: 1, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: null, couponCode: null, revision: 0, updatedBy: null, updatedAt: null };
// Between them, the three stores show every state the worker can answer.
const STORES = [
  { store: 'BL1', tz: 'America/New_York', today: '2026-12-02', public: true, settings: SET(), fridays: [
    F('2026-12-04', 'on_sale'),
    F('2026-12-11', 'paused', { id: 7, status: 'paused', revision: 2, confirmed: 12 }),
    F('2026-12-18', 'full', { id: 8, revision: 3, capacity: 20, confirmed: 18, held: 2, admitted: 0 }),
    F('2026-12-25', 'closed'),
  ] },
  { store: 'BL4', tz: 'America/New_York', today: '2026-12-02', public: true, settings: SET({ enabled: false, capacity: 40, revision: 1 }), fridays: [
    F('2026-12-04', 'off', { capacity: 40 }), F('2026-12-11', 'off', { capacity: 40 }), F('2026-12-18', 'off', { capacity: 40 }), F('2026-12-25', 'off', { capacity: 40 }),
  ] },
  // Indy East is on Eastern time too (America/Indiana/Indianapolis), and its store page is off on the website.
  { store: 'BL16', tz: 'America/Indiana/Indianapolis', today: '2026-12-04', public: false, settings: SET({ capacity: 30, revision: 5 }), fridays: [
    F('2026-12-04', 'ended', { id: 21, revision: 1, capacity: 30, confirmed: 30, admitted: 27 }),
    F('2026-12-11', 'upcoming', { capacity: 30 }),
    F('2026-12-18', 'cancelled', { id: 22, status: 'cancelled', revision: 2, capacity: 30 }),
    F('2026-12-25', 'upcoming', { capacity: 30 }),
  ] },
];

function mocks({ who, dark, STORES, DEFAULTS, mode }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
    localStorage.setItem('ptrHintShown', '1'); localStorage.setItem('swipeBackHintShown', '1');
    // Admins otherwise boot on Landing (the business picker), where the phone bar isn't shown.
    sessionStorage.setItem('retjg.activeBusiness', 'bl');
  } catch (e) {}
  window.__calls = []; window.__posts = [];
  // __fail[action] = { status, code, error, ...extra }: answers that action once with a refusal.
  window.__fail = {};
  const st = { stores: JSON.parse(JSON.stringify(STORES)), id: 100 };
  window.__st = st;
  const admin = who.role === 'superuser' || who.role === 'admin';
  const held = Array.isArray(who.stores) ? who.stores : [];
  const sees = code => admin || held.includes(code);
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  // The worker's siteOnlyKeys: a field it doesn't know is a 400, so the page can't send one unnoticed.
  const only = (b, keys) => Object.keys(b).find(k => !keys.includes(k));
  const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
  window.fetch = async (u, o = {}) => {
    const url = new URL(String(u), location.href);
    const action = url.searchParams.get('action');
    window.__calls.push(action + (url.searchParams.get('store') ? ':' + url.searchParams.get('store') : ''));
    const body = o.body && typeof o.body === 'string' ? JSON.parse(o.body) : null;
    if (body) window.__posts.push({ action, body });
    if (action === 'auth-me') return J(who);
    if (!/^ticket-/.test(action)) return J({ error: 'Forbidden' }, 403);
    if (mode === 'not-migrated') return J({ error: "Bin tickets aren't set up on the server yet: migration-107 has not run.", code: 'NOT_MIGRATED' }, 503);
    if (window.__fail[action]) { const f = window.__fail[action]; delete window.__fail[action]; const { status, ...rest } = f; return J(rest, status); }
    const isRead = action === 'ticket-events' || action === 'ticket-settings';
    if ((o.method || 'GET') !== (isRead ? 'GET' : 'POST')) return J({ error: 'Method not allowed' }, 405);
    const find = code => st.stores.find(s => s.store === code);
    switch (action) {
      case 'ticket-events': {
        const one = url.searchParams.get('store');
        if (one !== null && !sees(one)) return J({ error: 'Forbidden', code: 'STORE' }, 403);
        const list = (mode === 'empty' ? [] : st.stores).filter(s => (one === null || s.store === one) && sees(s.store));
        return J({ ok: true, now: new Date().toISOString(), canEditSettings: admin, stores: list.map(s => ({ ...s, canEdit: true })) });
      }
      case 'ticket-settings': {
        const s = find(url.searchParams.get('store'));
        return J({ ok: true, store: url.searchParams.get('store'), settings: s ? s.settings : DEFAULTS, canEditSettings: admin });
      }
      case 'ticket-settings-save': {
        if (!admin) return J({ error: 'Forbidden', code: 'REVIEWER_ONLY' }, 403);
        const bad = only(body, ['store', 'enabled', 'capacity', 'maxPerOrder', 'opensDaysBefore', 'opensAt', 'closesAt', 'lineBy', 'checkInCloses', 'couponText', 'couponCode', 'expectedRevision']);
        if (bad) return J({ error: `Unknown field: ${bad}` }, 400);
        if (body.checkInCloses !== undefined && !HM.test(body.checkInCloses || '')) return J({ error: 'checkInCloses is HH:MM' }, 400);
        if (typeof body.enabled !== 'boolean' || !isInt(body.capacity, 0, 2000) || !isInt(body.maxPerOrder, 1, 20) || !isInt(body.opensDaysBefore, 0, 6)
          || !['opensAt', 'closesAt', 'lineBy'].every(k => HM.test(body[k] || '')) || !isInt(body.expectedRevision, 0, 1e9)
          || !['couponText', 'couponCode'].every(k => body[k] === null || (typeof body[k] === 'string' && body[k] === body[k].trim() && body[k] !== ''))) {
          return J({ error: 'Every field is required, with the worker\'s types' }, 400);
        }
        let s = find(body.store);
        const cur = s ? s.settings.revision : 0;
        if (body.expectedRevision !== cur) return J({ error: 'These settings changed since you opened them. Reload and try again.', code: 'STALE' }, 409);
        const { store, expectedRevision, ...v } = body;
        const settings = { ...v, revision: cur + 1, updatedBy: who.email, updatedAt: new Date().toISOString() };
        if (s) s.settings = settings;
        else {
          s = { store, tz: 'America/Detroit', today: '2026-12-02', public: false, settings, fridays: [] };
          for (const d of ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']) {
            s.fridays.push({ date: d, id: null, capacity: v.capacity, maxPerOrder: v.maxPerOrder, lineBy: v.lineBy, status: 'on_sale',
              salesOpenAt: d + 'T05:00:00.000Z', salesCloseAt: d + 'T13:30:00.000Z', revision: 0, held: 0, confirmed: 0, admitted: 0, taken: 0,
              left: v.capacity, state: v.enabled ? 'upcoming' : 'off' });
          }
          st.stores.push(s);
        }
        return J({ ok: true, store, settings, canEditSettings: true });
      }
      case 'ticket-event-save': {
        const bad = only(body, ['store', 'date', 'newDate', 'capacity', 'maxPerOrder', 'status', 'expectedRevision']);
        if (bad) return J({ error: `Unknown field: ${bad}` }, 400);
        if (!sees(body.store)) return J({ error: 'Forbidden', code: 'EDIT' }, 403);
        if (!isInt(body.expectedRevision, 0, 1e9)) return J({ error: 'expectedRevision is required' }, 400);
        if (body.capacity !== undefined && !isInt(body.capacity, 0, 2000)) return J({ error: 'capacity is a whole number from 0 to 2000' }, 400);
        if (body.status !== undefined && !['on_sale', 'paused'].includes(body.status)) return J({ error: 'status is on_sale or paused' }, 400);
        if (body.newDate === undefined && body.capacity === undefined && body.status === undefined && body.maxPerOrder === undefined) return J({ error: 'Nothing to change' }, 400);
        const s = find(body.store), f = s && s.fridays.find(x => x.date === body.date);
        if (!f) return J({ error: 'date must be a Friday' }, 400);
        // A move (Change day): on its own, only to a day the worker offered, its sales window along with it.
        if (body.newDate !== undefined) {
          if (body.capacity !== undefined || body.status !== undefined || body.maxPerOrder !== undefined) return J({ error: 'Change the day on its own' }, 400);
          if (body.expectedRevision !== f.revision) return J({ error: 'This day changed since you opened it. Reload and try again.', code: 'STALE' }, 409);
          if (!(f.moveTo || []).includes(body.newDate)) return J({ error: 'newDate must be another day of the same week' }, 400);
          const shift = Date.parse(body.newDate) - Date.parse(f.date), on = iso => new Date(Date.parse(iso) + shift).toISOString();
          const fri = f.movedFrom || f.date;
          f.moveTo = [...f.moveTo.filter(d => d !== body.newDate), f.date].sort();
          Object.assign(f, { date: body.newDate, movedFrom: body.newDate === fri ? null : fri, salesOpenAt: on(f.salesOpenAt), salesCloseAt: on(f.salesCloseAt), state: 'upcoming', revision: f.revision + 1 });
          return J({ ok: true, store: body.store, friday: f });
        }
        if (['ended', 'closed', 'cancelled'].includes(f.state)) return J({ error: "This Friday's ticket sales have closed.", code: 'ENDED' }, 409);
        if (f.revision === 0 && !s.settings.enabled) return J({ error: 'Tickets are off for this store. Turn them on in its ticket settings first.', code: 'TICKETS_OFF' }, 409);
        if (body.expectedRevision !== f.revision) return J({ error: 'This Friday changed since you opened it. Reload and try again.', code: 'STALE' }, 409);
        // As the worker: a status-only change is refused too when the Friday already holds more than its spots.
        if ((body.capacity ?? f.capacity) < f.taken) {
          return J({ error: `${f.taken} spots are already reserved for this Friday, so it can't have fewer.`, code: 'BELOW_TAKEN', taken: f.taken }, 409);
        }
        if (body.capacity !== undefined) f.capacity = body.capacity;
        if (body.status !== undefined) f.status = body.status;
        if (f.id === null) f.id = ++st.id;
        f.revision++;
        f.left = Math.max(0, f.capacity - f.taken);
        f.state = f.status === 'paused' ? 'paused' : f.taken >= f.capacity ? 'full' : 'on_sale';
        return J({ ok: true, store: body.store, friday: f });
      }
    }
    return J({ error: 'Unknown action' }, 404);
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open(who, { dark = true, width = 1440, height = 900, mobile = false, mode = null, stores = STORES, go = true } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // Nothing leaves the test server: an <img> the page should never have made would be caught here too.
  await page.route(x => !x.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { who, dark, STORES: stores, DEFAULTS, mode });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__calls?.includes('auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(900);
  if (go) await openTK(page);
  return { page, errs };
}
async function openTK(page) {
  await page.evaluate(() => window.navigateToPage('bin-tickets'));
  await page.waitForTimeout(700);
}
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const SHOTS = process.env.SHOTS;
const shot = (page, name) => SHOTS ? page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }) : null;
const settle = page => page.waitForTimeout(400);
const shown = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'); }, sel);
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
const posts = (page, action) => page.evaluate(a => window.__posts.filter(p => p.action === a).map(p => p.body), action);
const calls = (page, action) => page.evaluate(a => window.__calls.filter(c => c === a || c.startsWith(a + ':')), action);
const visiblePages = page => page.$$eval('[id^="page-"]', ps => ps.filter(p => !p.classList.contains('hidden')).map(p => p.id));
const row = (store, date) => `#tk-fridays section[data-store="${store}"] tr[data-key="${store}|${date}"]`;
const rowText = (page, store, date) => text(page, row(store, date));
const msgUnder = (page, store, date) => page.evaluate(sel => {
  const r = document.querySelector(sel), n = r && r.nextElementSibling;
  return n && n.classList.contains('tk-msgrow') ? n.textContent.replace(/\s+/g, ' ').trim() : '';
}, row(store, date));
const acts = (page, store, date) => page.evaluate(sel => [...document.querySelectorAll(sel + ' button')].map(x => x.textContent.trim()), row(store, date));
// The app's own dialog (uiConfirm / uiAlert): answer it by its button's text. _uiDialog's overlay is the
// one it just appended to <body>, so take the LAST match.
async function answer(page, button) {
  const dlg = page.locator('body > [role="dialog"][aria-modal="true"]').last();
  await dlg.waitFor({ state: 'visible', timeout: 3000 });
  const msg = await dlg.textContent();
  await dlg.locator('button', { hasText: button }).first().click();
  await settle(page);
  return msg;
}
// "Exists" is not "a person can press it" (lesson 2026-09-14): scroll it into view, then ask what is
// under its centre.
const pressable = (page, sel) => page.evaluate(s => {
  const e = document.querySelector(s); if (!e) return 'missing';
  e.scrollIntoView({ block: 'center' });
  const r = e.getBoundingClientRect();
  if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) return `off-screen ${JSON.stringify([r.left, r.right, r.top, r.bottom])}`;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit && (hit === e || e.contains(hit)) ? 'ok' : `covered by ${hit && (hit.id || hit.className || hit.tagName)}`;
}, sel);

// Contrast of each visible text node (and filled field) under sel, against its composited ground.
// Each row says which kind it is, so the report can give badges, table text and buttons separately.
const CONTRAST = (sel) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, bb]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bb);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; };
  const over = (f, g) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + g[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255], st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue;
      const a = c.length > 3 ? c[3] : 1; if (a === 0) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const kind = e => e.closest('.tk-chip') ? 'badge' : e.closest('button') ? 'button' : e.closest('.tk-tbl') ? 'table' : (e.matches('input,select') ? 'field' : 'other');
  const out = [];
  for (const el of document.querySelectorAll(sel + ' *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const field = /^(INPUT|SELECT)$/.test(el.tagName) && el.type !== 'checkbox' && (el.value || el.tagName === 'SELECT');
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
const lowest = {};   // `${theme} ${kind}` → the lowest ratio measured
async function readable(page, sel, t, theme) {
  const rows = await page.evaluate(CONTRAST, sel);
  const bad = rows.filter(r => r.ratio < r.need);
  for (const r of rows) { const k = `${theme} ${r.kind}`; lowest[k] = Math.min(lowest[k] ?? Infinity, r.ratio); }
  check(rows.length > 0 && bad.length === 0,
    `[${t}] ${sel} clears AA (${rows.length} nodes, worst ${rows.length ? Math.min(...rows.map(r => r.ratio)) : '—'}:1)`
    + bad.slice(0, 6).map(x => `\n      ✗ ${x.ratio}:1 need ${x.need} [${x.kind}] "${x.text}"`).join(''));
}
const noSideways = (page, t) => page.evaluate(() => {
  const doc = document.documentElement.scrollWidth <= innerWidth;
  const inner = [...document.querySelectorAll('#page-bin-tickets .tk-panel, #page-bin-tickets .tk-tblwrap')]
    .filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.id || e.className);
  const out = [...document.querySelectorAll('#page-bin-tickets button, #page-bin-tickets input, #page-bin-tickets select')]
    .filter(e => e.getClientRects().length && (e.getBoundingClientRect().right > innerWidth + 1 || e.getBoundingClientRect().left < -1))
    .map(e => (e.textContent || e.dataset.k || e.id).trim().slice(0, 20));
  return { doc, sw: document.documentElement.scrollWidth, inner, out };
}).then(r => check(r.doc && !r.inner.length && !r.out.length,
  `[${t}] no sideways scroll: page ${r.sw}px, no panel or table scrolls inside, no control past the edge ${JSON.stringify({ inner: r.inner, out: r.out })}`));

const BL = [{ id: 'bl', name: 'Bargain Lane' }];
const SUPER = { authenticated: true, email: 'brian@bargainlane.com', name: 'Brian', role: 'superuser', stores: null, pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'a@bargainlane.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: BL };
const MANAGER = { authenticated: true, email: 'coliseum@bargainlane.com', name: 'Cole', role: 'manager', stores: ['BL1'], pages: {}, businesses: BL };
const SB_MANAGER = { authenticated: true, email: 'sb@bargainlane.com', name: 'Sam', role: 'manager', stores: ['BL2'], pages: {}, businesses: BL };
const ASSOC = { authenticated: true, email: 'assoc_7@associate.invalid', name: 'Dee Ramirez', role: 'staff', associate: true, pages: { 'bin-dump': 'edit' }, stores: ['BL1'], businesses: BL };

// ── 1. Each width and theme: what an admin and a manager see ───────────────────
for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';
  for (const [w, h, mobile, label] of [[1440, 900, false, 'desktop'], [390, 844, true, 'phone']]) {
    const tw = `${label} ${t}`;
    await section(`1 admin ${tw}`, async () => {
      const { page, errs } = await open(ADMIN, { dark, width: w, height: h, mobile });
      check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${tw}] the .dark class matches the theme under test`);
      check(await page.evaluate(() => !document.getElementById('nav-bin-tickets').classList.contains('hidden')
        && document.getElementById('nav-bin-tickets').closest('#nav-website-sub') !== null), `[${tw}] an admin has Bin Tickets in the Website group`);
      eq(await visiblePages(page), ['page-bin-tickets'], `[${tw}] the page opens`);
      const sub = await text(page, '#page-bin-tickets h1 + p');
      check(/customers reserve on bargainlane\.com/i.test(sub) && !/yet/.test(sub), `[${tw}] the line under the title says customers reserve on the website — ${sub}`);
      eq(await page.$$eval('#tk-fridays section.tk-panel', s => s.map(x => x.dataset.store)), ['BL1', 'BL4', 'BL16'], `[${tw}] one panel per store, in the worker's order`);
      check(/Sale days · Coliseum\s*Tickets on/.test(await text(page, '#tk-fridays section[data-store="BL1"] .tk-bar')), `[${tw}] a store's bar names it, with "Tickets on"`);
      check(/Tickets off/.test(await text(page, '#tk-fridays section[data-store="BL4"] .tk-bar')), `[${tw}] and "Tickets off" for a store with them off`);
      const r1 = await rowText(page, 'BL1', '2026-12-04');
      check(/Fri Dec 4/.test(r1) && /Thu 12:00\sAM → Fri 8:30\sAM/.test(r1), `[${tw}] a Friday reads "Fri Dec 4", sales "Thu 12:00 AM → Fri 8:30 AM" in the store's clock (${r1.slice(0, 80)})`);
      check(/On sale/.test(r1), `[${tw}] its state is "On sale"`);
      const nums = await page.evaluate(sel => [...document.querySelectorAll(sel + ' td.num')].map(td => td.textContent.replace(/\D/g, '')), row('BL1', '2026-12-11'));
      eq(nums, ['60', '12', '48', '0'], `[${tw}] spots, reserved, left, admitted`);
      for (const [store, date, want] of [['BL1', '2026-12-04', ['Pause', 'Change spots']], ['BL1', '2026-12-11', ['Reopen', 'Change spots']],
        ['BL1', '2026-12-18', ['Pause', 'Change spots']], ['BL1', '2026-12-25', []], ['BL4', '2026-12-04', []], ['BL16', '2026-12-04', []],
        ['BL16', '2026-12-11', ['Pause', 'Change spots']], ['BL16', '2026-12-18', []]]) {
        eq(await acts(page, store, date), want, `[${tw}] ${store} ${date} (${(await rowText(page, store, date)).match(/(On sale|Paused|Full|Store closed|Off|Ended|Upcoming|Cancelled)/)?.[0]}) offers ${want.length ? want.join(' / ') : 'nothing'}`);
      }
      const legend = await text(page, '#tk-fridays .tk-legend');
      for (const s of ['Upcoming', 'On sale', 'Full', 'Paused', 'Ended', 'Off', 'Store closed', 'Cancelled']) check(legend.includes(s), `[${tw}] the legend explains "${s}"`);
      check(await page.$$eval('#tk-fridays .tk-legend', l => l.length) === 1, `[${tw}] once, not once per store`);
      check(/store page is switched off on the website/.test(await text(page, '#tk-fridays section[data-store="BL16"] .tk-status')), `[${tw}] a store with tickets on but its page off says so`);
      // Settings: an admin's, on Coliseum.
      check(await shown(page, '#tk-settings'), `[${tw}] an admin gets Ticket settings`);
      eq(await page.$$eval('#tk-set-store option', o => o.map(x => [x.value, x.textContent])),
        [['BL1', 'Coliseum (BL1)'], ['BL4', 'Dupont (BL4)'], ['BL14', 'Battle Creek (BL14)'], ['BL16', 'Indy East (BL16)']], `[${tw}] the store picker names the four website stores from the app's own map`);
      eq(await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#tk-settings [data-k]')].map(e => [e.dataset.k, e.type === 'checkbox' ? e.checked : e.value]))),
        { enabled: true, capacity: '60', maxPerOrder: '4', opensDaysBefore: '1', opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: '', couponCode: '' }, `[${tw}] the form holds Coliseum's settings`);
      check(/Last saved .* by brian@bargainlane\.com/.test(await text(page, '#tk-settings .tk-status')), `[${tw}] and says who saved them last`);
      if (label === 'desktop') {
        // Alignment from the stylesheet, not the markup (lesson 2026-11-18).
        eq(await page.evaluate(() => [...document.querySelectorAll('#tk-fridays section[data-store="BL1"] th')].map(th => getComputedStyle(th).textAlign)),
          ['left', 'left', 'right', 'right', 'right', 'right', 'left', 'left'], `[${tw}] header alignment: text left, figures right`);
        eq(await page.evaluate(s => [...document.querySelectorAll(s + ' td')].map(td => getComputedStyle(td).textAlign), row('BL1', '2026-12-04')),
          ['left', 'left', 'right', 'right', 'right', 'right', 'left', 'left'], `[${tw}] and the cells under them`);
      } else {
        check(await page.evaluate(() => { const th = document.querySelector('#tk-fridays thead'); return th.getBoundingClientRect().height <= 1; }), `[${tw}] the header row steps aside on a phone`);
        check(/Spots 60\s*Reserved 0\s*Left 60\s*Admitted 0/.test(r1), `[${tw}] and each figure carries its label (${r1})`);
      }
      eq(await pressable(page, `${row('BL1', '2026-12-04')} [data-act="pause"]`), 'ok', `[${tw}] Pause can be pressed (on screen, nothing over it)`);
      eq(await pressable(page, '#tk-settings [data-act="save-settings"]'), 'ok', `[${tw}] Save settings can be pressed`);
      await noSideways(page, tw);
      await readable(page, '#page-bin-tickets', tw, t);
      // The open spots editor and a message are part of the page too.
      await page.click(`${row('BL1', '2026-12-18')} [data-act="spots"]`); await settle(page);
      await page.fill('#tk-spots', '5'); await page.click(`${row('BL1', '2026-12-18')} [data-act="spots-save"]`); await settle(page);
      check(/20 spots are already reserved/.test(await msgUnder(page, 'BL1', '2026-12-18')), `[${tw}] a refusal is said under its Friday`);
      await page.fill('#tk-settings [data-k="capacity"]', '61');
      await noSideways(page, `${tw} editing`);
      await readable(page, '#page-bin-tickets', `${tw} editing`, t);
      await shot(page, `tk-admin-${label}-${t}`);
      check(errs.length === 0, `[${tw}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
    });

    await section(`1 manager ${tw}`, async () => {
      const { page, errs } = await open(MANAGER, { dark, width: w, height: h, mobile });
      check(await page.evaluate(() => !document.getElementById('nav-bin-tickets').classList.contains('hidden')), `[${tw}] a Coliseum manager has Bin Tickets in the sidebar`);
      eq(await visiblePages(page), ['page-bin-tickets'], `[${tw}] and the router opens it`);
      eq(await page.$$eval('#tk-fridays section.tk-panel', s => s.map(x => x.dataset.store)), ['BL1'], `[${tw}] only their store's Fridays`);
      eq(await acts(page, 'BL1', '2026-12-04'), ['Pause', 'Change spots'], `[${tw}] with Pause and Change spots`);
      eq(await acts(page, 'BL1', '2026-12-11'), ['Reopen', 'Change spots'], `[${tw}] and Reopen on a paused Friday`);
      check(await page.evaluate(() => { const s = document.getElementById('tk-settings'); return s.classList.contains('hidden') && !s.innerHTML; }), `[${tw}] 🛑 no settings panel`);
      eq(await calls(page, 'ticket-settings'), [], `[${tw}] 🛑 and no settings are fetched`);
      eq(await pressable(page, `${row('BL1', '2026-12-04')} [data-act="spots"]`), 'ok', `[${tw}] Change spots can be pressed`);
      await noSideways(page, tw);
      await readable(page, '#page-bin-tickets', tw, t);
      await shot(page, `tk-manager-${label}-${t}`);
      check(errs.length === 0, `[${tw}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
    });
  }
}

// ── 2. Pause, reopen, change spots: the revision shown, and each refusal under its Friday ──
await section('2 friday writes', async () => {
  const { page, errs } = await open(SUPER, { dark: true });
  await page.click(`${row('BL1', '2026-12-04')} [data-act="pause"]`); await settle(page);
  eq((await posts(page, 'ticket-event-save'))[0], { store: 'BL1', date: '2026-12-04', expectedRevision: 0, status: 'paused' }, '🛑 Pause sends the store, the Friday, revision 0 (no row yet) and nothing else');
  check(/Paused/.test(await rowText(page, 'BL1', '2026-12-04')), 'the row now reads Paused');
  eq(await acts(page, 'BL1', '2026-12-04'), ['Reopen', 'Change spots'], 'and offers Reopen');
  check(/Sales paused/.test(await msgUnder(page, 'BL1', '2026-12-04')), 'and says so under it');
  await page.click(`${row('BL1', '2026-12-04')} [data-act="reopen"]`); await settle(page);
  eq((await posts(page, 'ticket-event-save'))[1], { store: 'BL1', date: '2026-12-04', expectedRevision: 1, status: 'on_sale' }, 'Reopen sends on_sale with the revision the pause returned');
  check(/On sale/.test(await rowText(page, 'BL1', '2026-12-04')), 'and it is on sale again');

  // Change spots below what is reserved: the worker's BELOW_TAKEN, said under the Friday, the typing kept.
  await page.click(`${row('BL1', '2026-12-11')} [data-act="spots"]`); await settle(page);
  eq(await page.evaluate(() => document.getElementById('tk-spots').value), '60', 'Change spots opens on the current number');
  check(await page.evaluate(() => document.activeElement && document.activeElement.id === 'tk-spots'), 'with the box focused');
  await page.fill('#tk-spots', '10');
  const before = (await calls(page, 'ticket-events')).length;
  await page.click(`${row('BL1', '2026-12-11')} [data-act="spots-save"]`); await settle(page);
  eq((await posts(page, 'ticket-event-save'))[2], { store: 'BL1', date: '2026-12-11', expectedRevision: 2, capacity: 10 }, 'Save sends the spots as a number, with the revision shown');
  check(/^12 spots are already reserved for this Friday, so it can't have fewer\.$/.test(await msgUnder(page, 'BL1', '2026-12-11')), `🛑 409 BELOW_TAKEN shows the server's words under that Friday (${await msgUnder(page, 'BL1', '2026-12-11')})`);
  eq(await page.evaluate(() => [document.getElementById('tk-spots')?.value, document.getElementById('tk-spots')?.min]), ['10', '12'], 'the box keeps what was typed, and its minimum is now the reserved count');
  check((await calls(page, 'ticket-events')).includes('ticket-events:BL1') && (await calls(page, 'ticket-events')).length === before + 1, 'and only that store is fetched again');
  await page.fill('#tk-spots', '80');
  await page.press('#tk-spots', 'Enter'); await settle(page);
  eq((await posts(page, 'ticket-event-save'))[3], { store: 'BL1', date: '2026-12-11', expectedRevision: 2, capacity: 80 }, 'Enter saves');
  check(/Spots 80|^Fri Dec 11.*80/.test(await rowText(page, 'BL1', '2026-12-11')) && /Spots set to 80/.test(await msgUnder(page, 'BL1', '2026-12-11')), `the row shows 80 spots and says so (${await rowText(page, 'BL1', '2026-12-11')})`);
  check(!(await page.$('#tk-spots')), 'and the box closes');

  // BELOW_TAKEN on a status-only change (the worker refuses a Reopen when more are held than its spots).
  await page.evaluate(() => { const f = window.__st.stores[0].fridays[1]; f.taken = 90; f.confirmed = 90; f.left = 0; });
  await page.click(`${row('BL1', '2026-12-11')} [data-act="reopen"]`); await settle(page);
  eq((await posts(page, 'ticket-event-save')).pop(), { store: 'BL1', date: '2026-12-11', expectedRevision: 3, status: 'on_sale' }, 'Reopen sends only the status');
  check(/^90 spots are already reserved for this Friday, so it can't have fewer\. Change its spots to at least 90 first\.$/.test(await msgUnder(page, 'BL1', '2026-12-11')),
    `🛑 409 BELOW_TAKEN on a Reopen says the server's words under the Friday, and what to do (${await msgUnder(page, 'BL1', '2026-12-11')})`);
  check(/Paused/.test(await rowText(page, 'BL1', '2026-12-11')) && /Reserved 90(?!\d)/.test(await rowText(page, 'BL1', '2026-12-11')), `and the Friday, fetched again, still reads Paused with the 90 reserved (${await rowText(page, 'BL1', '2026-12-11')})`);
  check(!(await page.$('#tk-spots')), 'no spots box was opened by it');

  // Not a number: said in place, nothing sent.
  const n = (await posts(page, 'ticket-event-save')).length;
  await page.click(`${row('BL1', '2026-12-18')} [data-act="spots"]`); await settle(page);
  await page.fill('#tk-spots', '2001'); await page.click(`${row('BL1', '2026-12-18')} [data-act="spots-save"]`); await settle(page);
  check(/whole number from 0 to 2000/.test(await msgUnder(page, 'BL1', '2026-12-18')) && (await posts(page, 'ticket-event-save')).length === n, '🛑 2001 spots is refused on the page and sends nothing');
  await page.press('#tk-spots', 'Escape'); await settle(page);
  check(!(await page.$('#tk-spots')), 'Escape closes the box');

  // STALE: someone else changed the Friday. The store is fetched again and the latest shown.
  await page.evaluate(() => { const f = window.__st.stores[0].fridays[2]; f.revision = 9; f.capacity = 25; f.left = 5; f.state = 'on_sale'; });
  await page.click(`${row('BL1', '2026-12-18')} [data-act="pause"]`); await settle(page);
  check(/This Friday changed since you opened it\. Reload and try again\. The latest is shown now\./.test(await msgUnder(page, 'BL1', '2026-12-18')), `🛑 409 STALE says so under the Friday (${await msgUnder(page, 'BL1', '2026-12-18')})`);
  check(/25/.test(await page.evaluate(s => document.querySelector(s + ' td.num').textContent, row('BL1', '2026-12-18'))), 'and shows what the other person saved (25 spots)');
  await page.click(`${row('BL1', '2026-12-18')} [data-act="pause"]`); await settle(page);
  eq((await posts(page, 'ticket-event-save')).pop(), { store: 'BL1', date: '2026-12-18', expectedRevision: 9, status: 'paused' }, 'so the next try sends the new revision, and lands');

  // ENDED and TICKETS_OFF: the worker's words, under the Friday, with the store fetched again.
  await page.evaluate(() => { window.__fail['ticket-event-save'] = { status: 409, code: 'ENDED', error: "This Friday's ticket sales have closed." };
    const f = window.__st.stores[2].fridays[1]; f.state = 'ended'; });
  await page.click(`${row('BL16', '2026-12-11')} [data-act="pause"]`); await settle(page);
  check(/This Friday's ticket sales have closed\./.test(await msgUnder(page, 'BL16', '2026-12-11')), '409 ENDED is said under the Friday');
  eq(await acts(page, 'BL16', '2026-12-11'), [], 'and once fetched again it reads Ended and offers nothing');
  await page.evaluate(() => { window.__fail['ticket-event-save'] = { status: 409, code: 'TICKETS_OFF', error: 'Tickets are off for this store. Turn them on in its ticket settings first.' }; });
  await page.click(`${row('BL16', '2026-12-25')} [data-act="pause"]`); await settle(page);
  check(/Tickets are off for this store/.test(await msgUnder(page, 'BL16', '2026-12-25')), '409 TICKETS_OFF is said under the Friday');
  // A 403 (a manager whose store was taken away) is said in place, in words.
  await page.evaluate(() => { window.__fail['ticket-event-save'] = { status: 403, code: 'EDIT', error: 'Forbidden' }; });
  await page.click(`${row('BL1', '2026-12-04')} [data-act="pause"]`); await settle(page);
  check(/can't change this store's sale days/.test(await msgUnder(page, 'BL1', '2026-12-04')), '403 EDIT says the account can\'t change this store');
  await readable(page, '#tk-fridays', 'after refusals', 'dark');
  check(errs.length === 0, `writes: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 3. Ticket settings: all fields, the revision shown, then the Fridays again ──
await section('3 settings', async () => {
  const { page, errs } = await open(ADMIN, { dark: false });
  await page.fill('#tk-settings [data-k="capacity"]', '80');
  check(await page.evaluate(() => document.querySelector('#tk-settings [data-k="capacity"]').classList.contains('tk-dirty')), 'a changed field is marked as changed (§4.8)');
  await page.fill('#tk-settings [data-k="closesAt"]', '09:00');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/close by the time the line forms/.test(await text(page, '#tk-settings .tk-setmsg')) && !(await posts(page, 'ticket-settings-save')).length, '🛑 closing after the line forms is refused on the page, nothing sent');
  await page.fill('#tk-settings [data-k="closesAt"]', '08:30');
  const ev = (await calls(page, 'ticket-events')).length;
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  eq((await posts(page, 'ticket-settings-save'))[0], { store: 'BL1', enabled: true, capacity: 80, maxPerOrder: 4, opensDaysBefore: 1, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: null, couponCode: null, expectedRevision: 3 },
    '🛑 Save sends every field, typed as the worker wants, with the revision shown');
  check(/Saved/.test(await text(page, '#tk-settings .tk-setmsg')), 'it says Saved');
  check((await calls(page, 'ticket-events')).length === ev + 1, 'and the Fridays are fetched again');
  check(/^80 spots each sale day/.test(await text(page, '#tk-fridays section[data-store="BL1"] .tk-status')), 'which show the new spots');
  check(!(await page.$('#tk-settings .tk-dirty')), 'nothing is marked changed after saving (second render)');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/Nothing has changed/.test(await text(page, '#tk-settings .tk-setmsg')) && (await posts(page, 'ticket-settings-save')).length === 1, 'saving again unchanged sends nothing');

  // The coupon (Brian, 2026-12-09): a code needs words, a code has no spaces, both are sent trimmed.
  await page.fill('#tk-settings [data-k="couponCode"]', 'BINS5');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/needs the coupon's words/.test(await text(page, '#tk-settings .tk-setmsg')) && (await posts(page, 'ticket-settings-save')).length === 1, '🛑 a code with no offer is refused on the page, nothing sent');
  await page.fill('#tk-settings [data-k="couponText"]', '$5\toff');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/one line of plain text/.test(await text(page, '#tk-settings .tk-setmsg')) && (await posts(page, 'ticket-settings-save')).length === 1, 'a tab in the offer is refused on the page, in words that say why');
  await page.fill('#tk-settings [data-k="couponText"]', '  $5 off $25 with your ticket  ');
  await page.fill('#tk-settings [data-k="couponCode"]', 'BINS 5');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/no spaces/.test(await text(page, '#tk-settings .tk-setmsg')) && (await posts(page, 'ticket-settings-save')).length === 1, 'a code with a space is refused on the page');
  await page.fill('#tk-settings [data-k="couponCode"]', 'BINS5');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  eq((await posts(page, 'ticket-settings-save'))[1], { store: 'BL1', enabled: true, capacity: 80, maxPerOrder: 4, opensDaysBefore: 1, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: '$5 off $25 with your ticket', couponCode: 'BINS5', expectedRevision: 4 },
    '🛑 the coupon is saved trimmed, with the rest of the settings');
  eq(await page.evaluate(() => [document.querySelector('#tk-settings [data-k="couponText"]').value, document.querySelector('#tk-settings [data-k="couponCode"]').value]),
    ['$5 off $25 with your ticket', 'BINS5'], 'and shown as saved');

  // A store never set up: the defaults, saved as revision 0, and its Fridays join the list.
  await page.selectOption('#tk-set-store', 'BL14'); await settle(page);
  check(/Battle Creek has no ticket settings yet/.test(await text(page, '#tk-settings .tk-status')) && /Not set up/.test(await text(page, '#tk-settings .tk-bar')), 'a store never set up says so');
  await page.check('#tk-settings [data-k="enabled"]');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/at least 1 spot/.test(await text(page, '#tk-settings .tk-setmsg')), 'turning tickets on with 0 spots is refused on the page');
  await page.fill('#tk-settings [data-k="capacity"]', '25');
  await page.selectOption('#tk-settings [data-k="opensDaysBefore"]', '2');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  eq((await posts(page, 'ticket-settings-save'))[2], { store: 'BL14', enabled: true, capacity: 25, maxPerOrder: 2, opensDaysBefore: 2, opensAt: '00:00', closesAt: '08:30', lineBy: '08:45', couponText: null, couponCode: null, expectedRevision: 0 },
    'a first save sends revision 0');
  eq(await page.$$eval('#tk-fridays section.tk-panel', s => s.map(x => x.dataset.store)), ['BL1', 'BL4', 'BL16', 'BL14'], 'and its Fridays appear');

  // Switching store with unsaved changes asks first; Cancel keeps them.
  await page.fill('#tk-settings [data-k="maxPerOrder"]', '6');
  await page.selectOption('#tk-set-store', 'BL4');
  const q = await answer(page, 'Cancel');
  check(/aren't saved/.test(q), `switching store with unsaved changes asks first (${q.slice(0, 60)})`);
  eq(await page.evaluate(() => [document.getElementById('tk-set-store').value, document.querySelector('#tk-settings [data-k="maxPerOrder"]').value]), ['BL14', '6'], 'Cancel keeps the store and the typing');

  // STALE: another admin saved first. The saved settings come back, and the page says the changes were dropped.
  await page.evaluate(() => { window.__st.stores.find(s => s.store === 'BL14').settings.revision = 7; });
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/changed since you opened them.*your changes were not kept/.test(await text(page, '#tk-settings .tk-setmsg')), `🛑 409 STALE says so beside Save (${await text(page, '#tk-settings .tk-setmsg')})`);
  eq(await page.evaluate(() => document.querySelector('#tk-settings [data-k="maxPerOrder"]').value), '2', 'and shows the saved settings again');
  // A 400 from the worker: its words, beside Save.
  await page.evaluate(() => { window.__fail['ticket-settings-save'] = { status: 400, error: 'maxPerOrder is a whole number from 1 to 20' }; });
  await page.fill('#tk-settings [data-k="maxPerOrder"]', '5');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/maxPerOrder is a whole number from 1 to 20/.test(await text(page, '#tk-settings .tk-setmsg')), "a 400 shows the server's error beside Save");
  eq(await page.evaluate(() => document.querySelector('#tk-settings [data-k="maxPerOrder"]').value), '5', 'and keeps the typing');
  await page.evaluate(() => { window.__fail['ticket-settings-save'] = { status: 403, code: 'REVIEWER_ONLY', error: 'Forbidden' }; });
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/Only a Bargain Lane admin/.test(await text(page, '#tk-settings .tk-setmsg')), '403 REVIEWER_ONLY is said in words');
  await readable(page, '#tk-settings', 'settings after refusals', 'light');
  check(errs.length === 0, `settings: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 4. Not migrated, empty, and the router ─────────────────────────────────────
for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';
  await section(`4 not migrated ${t}`, async () => {
    const { page, errs } = await open(ADMIN, { dark, width: 390, height: 844, mobile: true, mode: 'not-migrated' });
    eq(await text(page, '#tk-fridays .tk-empty'), "Bin tickets aren't set up on the server yet.", `[${t}] 503 NOT_MIGRATED says it plainly`);
    check(!(await page.$('#tk-fridays .tk-err')) && !(await page.$('#tk-fridays [data-act="retry"]')), `[${t}] as a fact, not an error with a Retry`);
    check(await page.evaluate(() => document.getElementById('tk-settings').classList.contains('hidden')), `[${t}] and shows no settings`);
    await noSideways(page, `not migrated ${t}`);
    await readable(page, '#page-bin-tickets', `not migrated ${t}`, t);
    check(errs.length === 0, `[${t}] not migrated: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
}
await section('4 empty', async () => {
  const { page } = await open(ADMIN, { dark: true, mode: 'empty' });
  check(/No store has ticket settings yet/.test(await text(page, '#tk-fridays .tk-empty')), 'an admin with no store set up is told how to start');
  check(await shown(page, '#tk-settings'), 'with the settings below');
  const m = await open(MANAGER, { dark: false, mode: 'empty' });
  check(/None of your stores has tickets set up yet/.test(await text(m.page, '#tk-fridays .tk-empty')), 'a manager is told an admin turns them on');
});
await section('4 failed load', async () => {
  const { page } = await open(ADMIN, { dark: true, go: false });
  await page.evaluate(() => { window.__fail['ticket-events'] = { status: 500, error: 'D1 is having a moment' }; });
  await openTK(page);
  check(/Couldn't load the sale days\. D1 is having a moment/.test(await text(page, '#tk-fridays .tk-err')), "another failure shows the server's words, with Retry");
  await page.click('#tk-fridays [data-act="retry"]'); await settle(page);
  check(await page.$$eval('#tk-fridays section.tk-panel', s => s.length) === 3, 'and Retry loads the Fridays');
});
await section('4 who', async () => {
  for (const [who, name] of [[SB_MANAGER, 'a South Bend manager'], [ASSOC, 'an associate']]) {
    const { page } = await open(who, { dark: true, go: false });
    check(await page.evaluate(() => document.getElementById('nav-bin-tickets').classList.contains('hidden')), `🛑 ${name} has no Bin Tickets in the sidebar`);
    await openTK(page);
    check(!(await visiblePages(page)).includes('page-bin-tickets'), `🛑 and the router refuses them the page`);
    check(!(await calls(page, 'ticket-events')).length, '   and nothing is fetched');
  }
  const { page } = await open(ADMIN, { dark: false, width: 390, height: 844, mobile: true, go: false });
  await page.click('#bn-menu'); await settle(page);
  const web = await page.evaluate(() => [...document.querySelectorAll('#menu-list [data-menu-sec]')].filter(s => !s.hidden && s.querySelector('h2').textContent === 'Website')
    .map(s => [...s.querySelectorAll('.menu-row[data-page]')].map(r => r.dataset.page))[0] || null);
  eq(web, ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'bin-tickets', 'bin-checkin'], "the phone's Menu lists it under Website, before Check in");
  await page.click('#menu-list .menu-row[data-page="bin-tickets"]'); await page.waitForTimeout(700);
  eq(await visiblePages(page), ['page-bin-tickets'], 'and its row opens the page');
  check(await page.evaluate(() => window.navBusinessAudit().length === 0), 'every nav id, Bin Tickets included, is classified for the business switch');
});

// ── 5. Hostile server strings render as text ────────────────────────────────────
await section('5 escaping', async () => {
  const HOSTILE = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
  const evil = JSON.parse(JSON.stringify(STORES));
  evil[0].settings.updatedBy = HOSTILE;
  evil[0].fridays[3].state = '<img src=x onerror=window.__xss=1>';
  evil[1].fridays[0].date = '2026-12-04" data-pwned="1';
  const { page, errs } = await open(SUPER, { dark: true, stores: evil });
  await page.evaluate(h => { window.__fail['ticket-event-save'] = { status: 409, code: 'STALE', error: h }; }, HOSTILE);
  await page.click(`${row('BL1', '2026-12-04')} [data-act="pause"]`); await settle(page);
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.__xss === undefined), '🛑 no hostile handler ran');
  eq(await page.$$eval('#page-bin-tickets img', i => i.length), 0, '🛑 no <img> was made from a server string');
  check(!(await page.$('[data-pwned]')), '🛑 a quote in a server string cannot add an attribute');
  check((await msgUnder(page, 'BL1', '2026-12-04')).includes('<img src=x onerror="window.__xss'), 'an error carrying markup is shown as text');
  check((await text(page, '#tk-settings .tk-status')).includes('by <img src=x onerror='), 'so is a "saved by" carrying markup');
  check((await rowText(page, 'BL1', '2026-12-25')).includes('<img src=x onerror=window.__xss=1>'), 'and an unknown state, which offers no actions');
  check(errs.length === 0, `escaping: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 6. The page's <style> styles only the page ──────────────────────────────────
await section('6 scoped style', async () => {
  const { page } = await open(ADMIN, { dark: true, go: false });
  const r = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('#page-bin-tickets style')].map(s => s.sheet);
    const loose = [];
    let n = 0;
    const walk = rules => { for (const rule of rules) {
      if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules); continue; }
      if (!rule.selectorText) continue;
      for (const sel of rule.selectorText.split(',')) { n++; if (!/^\s*(\.dark |html[.\w-]* )?#page-bin-tickets\b/.test(sel)) loose.push(sel.trim()); }
    } };
    sheets.forEach(s => walk(s.cssRules));
    return { sheets: sheets.length, n, loose };
  });
  check(r.sheets === 1 && r.n > 40 && r.loose.length === 0, `🛑 every selector in the page's <style> starts at #page-bin-tickets (${r.n} selectors, loose: ${JSON.stringify(r.loose.slice(0, 4))})`);
  const leak = await page.evaluate(() => { const d = document.createElement('div'); d.className = 'tk-panel tk-chip tk-btn hidden'; document.body.appendChild(d);
    const cs = getComputedStyle(d); const out = [cs.borderRadius, cs.paddingLeft]; d.remove(); return out; });
  eq(leak, ['0px', '0px'], "a tk-* class outside the page gets none of the page's rules");
});

// ── 7. Check-in closes (migration-115; Brian, 2026-12-17: 9:00 AM by default, per store) ──
await section('7 check-in closes', async () => {
  const withClose = STORES.map(x => x.store === 'BL1' ? { ...x, settings: SET({ checkInCloses: '09:00' }) } : x);
  const { page, errs } = await open(ADMIN, { dark: false, width: 390, height: 900, mobile: true, stores: withClose });
  await page.waitForSelector('#tk-settings [data-k="checkInCloses"]', { timeout: 8000 });
  eq(await page.inputValue('#tk-settings [data-k="checkInCloses"]'), '09:00', 'the store\'s check-in close time is shown (9:00 AM)');
  check(/After this, nobody can check a ticket in, managers included\./.test(await text(page, '#tk-settings')), 'with what it does');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the new line fits a 390 px phone');
  await page.fill('#tk-settings [data-k="checkInCloses"]', '08:40');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  check(/Check-in must close after the line forms\./.test(await text(page, '#tk-settings .tk-setmsg')) && !(await posts(page, 'ticket-settings-save')).length,
    '🛑 at or before the line-by time is refused on the page, nothing sent');
  await page.fill('#tk-settings [data-k="checkInCloses"]', '09:30');
  await page.click('#tk-settings [data-act="save-settings"]'); await settle(page);
  eq((await posts(page, 'ticket-settings-save'))[0]?.checkInCloses, '09:30', 'Save sends the new time');
  check(/Saved/.test(await text(page, '#tk-settings .tk-setmsg')), 'it says Saved');
  eq(errs, [], 'no page errors');
  // A worker from before migration-115 sends no such field: none is shown, and none is sent.
  const { page: old } = await open(ADMIN, { dark: false, width: 390, height: 900, mobile: true });
  await old.waitForSelector('#tk-settings [data-k="capacity"]', { timeout: 8000 });
  check(!(await old.$('#tk-settings [data-k="checkInCloses"]')), 'an older worker: no check-in field');
});

// ── 8. Change day (Brian, 2026-12-24: "if we have to change the day from Friday to Saturday") ──
// Christmas: the closed Friday can be moved; a Friday with reservations can't; next week's is untouched.
const XMAS = [{ store: 'BL1', tz: 'America/New_York', today: '2026-12-22', public: true, settings: SET({ opensAt: '16:00' }), fridays: [
  F('2026-12-25', 'closed', { salesOpenAt: '2026-12-24T21:00:00.000Z', movedFrom: null, moveTo: ['2026-12-23', '2026-12-24', '2026-12-26', '2026-12-27', '2026-12-28'] }),
  F('2027-01-01', 'upcoming', { movedFrom: null, moveTo: ['2026-12-31', '2027-01-02'] }),
  F('2027-01-08', 'on_sale', { id: 9, revision: 1, confirmed: 4, movedFrom: null, moveTo: [] }),
  F('2027-01-16', 'upcoming', { id: 10, revision: 2, movedFrom: '2027-01-15', moveTo: ['2027-01-15'] }),
] }];
const DAY = '#tk-day';
const clickAct = (page, store, date, act) => page.click(`${row(store, date)} [data-act="${act}"]`);
for (const dark of [true, false]) {
  for (const [w, h, mobile, label] of [[1440, 900, false, 'desktop'], [390, 844, true, 'phone']]) {
    const t = `${label} ${dark ? 'dark' : 'light'}`;
    await section(`8 change day ${t}`, async () => {
      const { page, errs } = await open(MANAGER, { dark, width: w, height: h, mobile, stores: XMAS });
      check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${t}] the theme under test`);
      eq(await acts(page, 'BL1', '2026-12-25'), ['Change day'], `[${t}] a closed Friday offers Change day, and nothing else`);
      eq(await acts(page, 'BL1', '2027-01-01'), ['Pause', 'Change spots', 'Change day'], `[${t}] a coming Friday offers it too`);
      eq(await acts(page, 'BL1', '2027-01-08'), ['Pause', 'Change spots'], `[${t}] 🛑 one with reservations doesn't`);
      check(/Sat Jan 16\s*Moved from Fri Jan 15/.test(await rowText(page, 'BL1', '2027-01-16')), `[${t}] a moved sale says which Friday it was`);
      await clickAct(page, 'BL1', '2026-12-25', 'day'); await settle(page);
      eq(await page.$$eval(`${DAY} option`, o => o.map(x => x.textContent)), ['Pick a day', 'Wed Dec 23', 'Thu Dec 24', 'Sat Dec 26', 'Sun Dec 27', 'Mon Dec 28'], `[${t}] the days are the worker's`);
      eq(await page.evaluate(() => document.activeElement && document.activeElement.id), 'tk-day', `[${t}] the picker has the focus`);
      for (const sel of [DAY, '#tk-fridays [data-act="day-save"]', '#tk-fridays [data-act="edit-cancel"]']) eq(await pressable(page, sel), 'ok', `[${t}] ${sel} can be pressed`);
      await noSideways(page, `${t}, picker open`);
      await readable(page, '#tk-fridays', `${t}, picker open`, dark ? 'dark' : 'light');
      await shot(page, `day-open-${label}-${dark ? 'dark' : 'light'}`);
      await clickAct(page, 'BL1', '2026-12-25', 'day-save'); await settle(page);
      check(/Pick the new day first\./.test(await msgUnder(page, 'BL1', '2026-12-25')) && !(await posts(page, 'ticket-event-save')).length, `[${t}] Save with no day picked says so and sends nothing`);
      await page.selectOption(DAY, '2026-12-26');
      await clickAct(page, 'BL1', '2026-12-25', 'day-save'); await settle(page);
      eq(await posts(page, 'ticket-event-save'), [{ store: 'BL1', date: '2026-12-25', expectedRevision: 0, newDate: '2026-12-26' }], `[${t}] Save sends the new day and the revision shown, and nothing else`);
      check(!(await page.$(row('BL1', '2026-12-25'))), `[${t}] the Friday is gone from the list`);
      const r = await rowText(page, 'BL1', '2026-12-26');
      check(/Sat Dec 26\s*Moved from Fri Dec 25/.test(r) && /Upcoming/.test(r), `[${t}] the Saturday is there, "Moved from Fri Dec 25" (${r.slice(0, 60)})`);
      check(/^Moved from Fri Dec 25 to Sat Dec 26\. Sales open Fri 4:00\sPM and close Sat 8:30\sAM\.$/.test(await msgUnder(page, 'BL1', '2026-12-26')), `[${t}] and the answer says when sales open and close now`);
      eq(await acts(page, 'BL1', '2026-12-26'), ['Pause', 'Change spots', 'Change day'], `[${t}] it changes like any other day`);
      await noSideways(page, `${t}, moved`);
      await readable(page, '#tk-fridays', `${t}, moved`, dark ? 'dark' : 'light');
      await shot(page, `day-moved-${label}-${dark ? 'dark' : 'light'}`);
      eq(errs, [], `[${t}] no page errors`);
    });
  }
}
await section('8 change day, refused', async () => {
  const { page } = await open(MANAGER, { dark: false, stores: XMAS });
  // Someone reserved while the picker was open: the row comes back as the server has it, with the reason.
  await clickAct(page, 'BL1', '2027-01-01', 'day'); await page.selectOption(DAY, '2027-01-02');
  await page.evaluate(() => { window.__fail['ticket-event-save'] = { status: 409, code: 'HAS_RESERVATIONS', taken: 2, error: "2 spots are already reserved for Friday, January 1, so its day can't change." };
    Object.assign(window.__st.stores[0].fridays[1], { confirmed: 2, taken: 2, left: 58, moveTo: [], revision: 1 }); });
  await clickAct(page, 'BL1', '2027-01-01', 'day-save'); await settle(page);
  check(/2 spots are already reserved for Friday, January 1, so its day can't change\./.test(await msgUnder(page, 'BL1', '2027-01-01')), '🛑 a reservation that landed first: the reason, under its row');
  eq(await acts(page, 'BL1', '2027-01-01'), ['Pause', 'Change spots'], 'and Change day is gone');
  // Someone else moved it first: the reason shows under the row it is on now, not nowhere.
  await clickAct(page, 'BL1', '2026-12-25', 'day'); await page.selectOption(DAY, '2026-12-26');
  await page.evaluate(() => { window.__fail['ticket-event-save'] = { status: 409, code: 'STALE', error: "That week's sale is on Sunday, December 27." };
    Object.assign(window.__st.stores[0].fridays[0], { date: '2026-12-27', movedFrom: '2026-12-25', state: 'upcoming', revision: 1 }); });
  await clickAct(page, 'BL1', '2026-12-25', 'day-save'); await settle(page);
  check(/That week's sale is on Sunday, December 27\. The latest is shown now\./.test(await msgUnder(page, 'BL1', '2026-12-27')), '🛑 moved by someone else meanwhile: said under the day it is on now');
  // Escape and Cancel close it, sending nothing more.
  const sent = (await posts(page, 'ticket-event-save')).length;
  await clickAct(page, 'BL1', '2027-01-16', 'day'); await page.press(DAY, 'Escape'); await settle(page);
  check(!(await page.$(DAY)), 'Escape closes the picker');
  await clickAct(page, 'BL1', '2027-01-16', 'day'); await clickAct(page, 'BL1', '2027-01-16', 'edit-cancel'); await settle(page);
  check(!(await page.$(DAY)) && (await posts(page, 'ticket-event-save')).length === sent, 'so does Cancel, and neither sends anything');
  // A worker from before this change sends no moveTo.
  const { page: old } = await open(MANAGER, { dark: false });
  check(!(await old.$('#tk-fridays [data-act="day"]')), 'an older worker: no Change day anywhere');
});

await b.close(); srv.close();
const failed = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  ✗  '} ${m}`);
console.log('\nlowest contrast measured, by theme and kind:');
for (const k of Object.keys(lowest).sort()) console.log(`  ${k.padEnd(14)} ${lowest[k]}:1`);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
