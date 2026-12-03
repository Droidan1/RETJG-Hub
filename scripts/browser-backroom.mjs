// Backroom Inventory (Phase 1) — driven in a REAL BROWSER against the real app shell, with the
// worker faked inside the page in the shapes docs/plans/backroom-inventory.md fixes.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately: the runner globs `test-*` and this needs
// playwright-core and a Chromium, neither of which is a repo dependency. Run it by hand
// after a change to the page:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-backroom.mjs
//
// (PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs loads it from elsewhere, and
// PLAYWRIGHT_CHROMIUM names the browser; the default is /opt/pw-browsers/chromium.)
//
// What it holds the page to (CLAUDE.md "UI work", DESIGN.md §4.8):
//   1. contrast ≥ 4.5:1 for every piece of text on every tab, computed from what the browser
//      paints over the real composited ground — light, dark and pure black, phone and desktop;
//   2. no sideways scroll on a 390px phone;
//   3. the steppers, the group subtotals that wait for every child, the total;
//   4. a draft that survives a reload, and is gone after a submit;
//   5. submit, the "changed since submitted" state, and a refusal read back to the person;
//   6. the SECOND render (trap 8): tabs, stores, weeks and views switched back and forth;
//   7. who sees what: an executive has no Submit and no Setup, an associate This week + Log;
//   8. loading, failed + Retry, and the not-set-up-yet answer.
//
// BK_SHOTS=<dir> also saves a full-page screenshot of every tab, theme and width there.
//
// 🛑 THE APP'S THEME IS localStorage, NOT prefers-color-scheme (see browser-bin-dump.mjs).
let chromium;
try {
  ({ chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core'));
} catch (e) {
  console.error(
    '\nThis check needs playwright-core, which is not a dependency of this repo.\n\n' +
    '  npm install --no-save playwright-core\n' +
    '  bash scripts/build.sh < /dev/null\n' +
    '  node scripts/browser-backroom.mjs\n\n' +
    'A Chromium is also needed: /opt/pw-browsers/chromium, or PLAYWRIGHT_CHROMIUM.\n');
  process.exit(2);
}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh < /dev/null first.'); process.exit(2); }
if (fs.readFileSync(path.join(root, 'index.html'), 'utf8') !== fs.readFileSync(path.join(repo, 'index.html'), 'utf8')) {
  console.error('dist/index.html is older than index.html — rebuild first.'); process.exit(2);
}
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PORT = Number(process.env.BK_PORT) || 8097;
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, r));

const results = [], measured = [];
const check = (c, m) => { results.push([!!c, m]); };

// ── The fake worker, run inside the page ──────────────────────────────────
// Sample numbers only (the repo is public). "Now" is fixed at Monday 7 Dec 2026, 2:00 PM Eastern,
// the day the count is due. Every call is recorded, so a check can say what was SENT.
function pageMocks({ who, theme, opts }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
    // A Mac's Chrome reports Touch ID, so the app offers a passkey a beat after boot and its modal
    // swallows every click (as in browser-mobile-menu.mjs). Dismissed as a user would.
    localStorage.setItem('bioPromptDismissed', '1');
    localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  const CATS = [
    { id: 1, name: 'Food & Beverage', group: 'Consumables' }, { id: 2, name: 'HBA / Cosmetics', group: 'Consumables' },
    { id: 3, name: 'Pet', group: 'Consumables' }, { id: 4, name: 'Kitchen', group: 'Home' },
    { id: 5, name: 'Soft Home / Bedding', group: 'Home' }, { id: 6, name: 'Furniture', group: null },
    { id: 7, name: 'TV 55" & up', group: null }, { id: 8, name: 'Coats', group: 'Softlines' },
    { id: 9, name: 'Shoes', group: 'Softlines' }, { id: 10, name: 'x" data-pwned="1', group: null },
    { id: 11, name: 'Other pallets', group: null },
  ];
  const LABEL = { BL1: 'Coliseum', BL2: 'South Bend', BL4: 'Dupont', BL14: 'Battle Creek', BL16: 'Indy East' };
  const DUE = '2026-12-07', PREV = '2026-11-30';
  const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const sample = (store, due, id) => { let h = 7; for (const ch of store + due + id) h = (h * 31 + ch.charCodeAt(0)) % 997; return h % 9; };
  const fullCounts = (store, due, skip) => Object.fromEntries(CATS.filter(c => !(skip && c.id === 11)).map(c => [String(c.id), sample(store, due, c.id)]));
  const sum = c => c ? Object.values(c).reduce((a, b) => a + b, 0) : null;
  const M = window.__bk = {
    calls: [], who, state: opts.state || 'open', notMigrated: !!opts.notMigrated, failCount: opts.failCount || 0,
    submitFail: null, delay: 0,
    subs: {},   // store → {submission, counts, notes}
    cats: CATS.map(c => ({ ...c, addedFrom: '2000-01-01', retiredFrom: null }))
      .concat([{ id: 12, name: 'Rugs', group: null, addedFrom: '2026-12-14', retiredFrom: null }])
      .map(c => c.id === 9 ? { ...c, retiredFrom: '2026-12-14' } : c),
  };
  if (opts.submitted) for (const st of ['BL1', 'BL4']) M.subs[st] = { submission: { by: 'jordan@example.com', role: 'manager', at: '2026-12-07T16:40:00.000Z', late: false, editedBy: null, editedAt: null },
    counts: fullCounts(st, DUE), notes: { 8: 'Three are gaylords' } };
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const role = who.role, admin = role === 'admin' || role === 'superuser';
  const level = (who.pages || {}).backroom;
  const canEditFor = (state, sub) => {
    if (role === 'executive' || (who.associate && level !== 'edit')) return 'read_only';
    if (state === 'closed') return 'closed';
    if (admin) return null;
    if (state === 'open') return null;
    if (state === 'late') return sub ? 'submitted_late_admin_only' : null;
    return 'locked';
  };
  const API = 'https://api.retjghub.com/';
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action'), q = k => url.searchParams.get(k);
    let body = null; try { body = o.body ? JSON.parse(o.body) : null; } catch (e) {}
    M.calls.push({ action, url: s, body, method: o.method || 'GET' });
    if (action === 'auth-me') return J(M.who);
    if (!String(action).startsWith('backroom-')) return J({ ok: false, error: 'not in this harness' }, 404);
    if (M.delay) await new Promise(r => setTimeout(r, M.delay));
    if (M.notMigrated) return J({ error: "Backroom Inventory isn't set up yet", code: 'NOT_MIGRATED' }, 503);
    if (M.failCount > 0) { M.failCount--; return J({ error: 'D1 is having a moment' }, 500); }
    if (opts.bare) return J({ ok: true });   // a 200 with nothing in it
    const mine = admin ? Object.keys(LABEL) : (who.stores || []);
    if (action === 'backroom-count') {
      const store = q('store');
      if (!mine.includes(store)) return J({ error: 'Forbidden for this store', code: 'NO_STORE_ACCESS' }, 403);
      const sub = M.subs[store], state = M.state;
      const why = canEditFor(state, sub);
      return J({ ok: true, store, storeLabel: LABEL[store], due: DUE, state,
        opensAt: '2026-12-06T05:00:00.000Z', dueAt: '2026-12-08T04:59:59.999Z', nextOpensAt: '2026-12-13T05:00:00.000Z',
        categories: CATS, counts: sub ? sub.counts : null, notes: sub ? sub.notes : {}, submission: sub ? sub.submission : null,
        last: { due: PREV, counts: fullCounts(store, PREV, true), total: sum(fullCounts(store, PREV, true)) },
        canEdit: !why, editReason: why });
    }
    if (action === 'backroom-submit') {
      if (role === 'executive') return J({ error: 'Executives can see counts but not change them', code: 'READ_ONLY' }, 403);
      if (M.submitFail) { const f = M.submitFail; M.submitFail = null; if (f.then) f.then(); return J({ error: f.error, code: f.code }, f.status); }
      const counts = {};
      for (const c of CATS) { const v = body.counts[String(c.id)]; counts[String(c.id)] = v == null ? 0 : v; }
      const prev = M.subs[body.store];
      const at = '2026-12-07T19:00:00.000Z', by = who.associate ? who.name : who.email;
      M.subs[body.store] = { counts, notes: body.notes || {}, submission: prev
        ? { ...prev.submission, editedBy: by, editedAt: at }
        : { by, role: who.associate ? 'associate' : role, at, late: M.state === 'late', editedBy: null, editedAt: null } };
      return J({ ok: true, total: sum(counts), submission: M.subs[body.store].submission });
    }
    if (action === 'backroom-log') {
      const store = q('store'), n = Number(q('weeks')) === 13 ? 13 : 8;
      const end = M.subs[store] ? DUE : PREV;
      const weeks = [...Array(n).keys()].map(i => {
        const due = addDays(end, -7 * i);
        if (due === DUE) { const s = M.subs[store]; return { due, status: s.submission.late ? 'late' : 'ok', by: s.submission.by, role: s.submission.role, at: s.submission.at, total: sum(s.counts), counts: s.counts }; }
        if (i === 3) return { due, status: 'missed', by: null, role: null, at: null, total: null, counts: null };
        const c = fullCounts(store, due, i >= 2);
        return { due, status: i === 5 ? 'late' : 'ok', by: i === 4 ? 'Taylor S' : 'jordan@example.com', role: i === 4 ? 'associate' : 'manager',
          at: addDays(due, -1) + 'T20:15:00.000Z', total: sum(c), counts: c };
      });
      return J({ ok: true, store, storeLabel: LABEL[store], upcoming: DUE, weeks,
        categories: CATS.map(c => ({ ...c, addedFrom: c.id === 11 ? '2026-11-23' : '2000-01-01', retiredFrom: null })) });
    }
    if (action === 'backroom-all') {
      if (!(admin || role === 'executive')) return J({ error: 'All stores is for admins, superusers and executives', code: 'NOT_ALLOWED' }, 403);
      const stores = Object.keys(LABEL).filter(st => mine.includes(st));
      const dues = [...Array(9).keys()].map(i => addDays(DUE, -7 * i));
      if (q('view') === 'weeks') {
        const ds = dues.slice(0, Number(q('weeks')) || 8);
        return J({ ok: true, view: 'weeks', dues: ds, stores: stores.map(st => ({ store: st, label: LABEL[st], weeks: ds.map((d, i) => {
          if (i === 0) return M.subs[st] || st === 'BL1' ? { due: d, status: 'ok', total: sum(M.subs[st] ? M.subs[st].counts : fullCounts(st, d)) } : { due: d, status: 'due', total: null };
          if (st === 'BL2' && i === 2) return { due: d, status: 'missed', total: null };
          if (st === 'BL16' && i === 7) return { due: d, status: 'none', total: null };
          return { due: d, status: st === 'BL14' && i === 1 ? 'late' : 'ok', total: sum(fullCounts(st, d)) };
        }) })) });
      }
      const due = q('due') || DUE, prevDue = addDays(due, -7), cur = due === DUE;
      return J({ ok: true, due, prevDue, state: cur ? M.state : 'locked', dueAt: addDays(due, 1) + 'T04:59:59.999Z', dues,
        categories: M.cats.filter(c => c.addedFrom <= due).map(c => ({ ...c, retiredFrom: null })),
        stores: stores.map(st => {
          let status = 'ok', c = fullCounts(st, due);
          if (cur && st !== 'BL1' && st !== 'BL14' && !M.subs[st]) { status = 'due'; c = null; }
          if (cur && M.subs[st]) c = M.subs[st].counts;
          if (st === 'BL14') status = cur ? 'late' : 'ok';
          if (!cur && st === 'BL2') { status = 'missed'; c = null; }
          if (!cur && st === 'BL16' && due === dues[8]) { status = 'none'; c = null; }
          const pc = fullCounts(st, prevDue);
          return { store: st, label: LABEL[st], status, by: c ? 'casey@example.com' : null, role: c ? 'manager' : null,
            at: c ? addDays(due, -1) + 'T21:05:00.000Z' : null, total: sum(c), prevTotal: sum(pc), counts: c, prevCounts: pc };
        }) });
    }
    if (action === 'backroom-categories') {
      const eff = '2026-12-14';
      if ((o.method || 'GET') === 'POST') {
        if (!admin) return J({ error: 'Only admins and superusers change the categories', code: 'ADMIN_ONLY' }, 403);
        for (const id of body.retire || []) { const c = M.cats.find(x => x.id === id); if (c.addedFrom === eff) M.cats = M.cats.filter(x => x !== c); else c.retiredFrom = eff; }
        for (const id of body.restore || []) { const c = M.cats.find(x => x.id === id); c.retiredFrom = null; }
        let next = 100;
        for (const a of body.add || []) M.cats.push({ id: next++, name: a.name, group: a.group, addedFrom: eff, retiredFrom: null });
      }
      return J({ ok: true, effectiveFrom: eff, canEdit: admin, categories: M.cats.filter(c => !c.retiredFrom || c.retiredFrom >= eff) });
    }
    return J({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 404);
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
// BK_ONLY=<text> runs only the sections whose name contains it.
async function section(name, fn) {
  if (process.env.BK_ONLY && !name.includes(process.env.BK_ONLY)) return;
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const BL = [{ id: 'bl', name: 'Bargain Lane' }];
const MANAGER = { authenticated: true, email: 'jordan@example.com', name: 'Jordan P', role: 'manager', stores: ['BL4'], pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'admin@example.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: BL };
const EXEC = { authenticated: true, email: 'exec@example.com', name: 'Exec', role: 'executive', stores: ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'], pages: {}, businesses: BL };
const ASSOC = { authenticated: true, email: 'assoc_usr_0000000000000002@associate.invalid', role: 'staff', name: 'Taylor S',
  associate: true, pages: { backroom: 'edit' }, stores: ['BL4'], businesses: BL };
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 900 };

async function open({ who = MANAGER, theme = 'light', vp = PHONE, opts = {}, ctx: reuse } = {}) {
  const ctx = reuse || await b.newContext({ viewport: vp, isMobile: vp === PHONE, hasTouch: vp === PHONE,
    deviceScaleFactor: 2, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // 🛑 Everything that is not this server is refused, so nothing reaches a real worker.
  await page.route(u => !u.href.startsWith(`http://127.0.0.1:${PORT}`), r => r.abort());
  await page.clock.setFixedTime(new Date('2026-12-07T19:00:00.000Z'));
  await page.addInitScript(pageMocks, { who, theme, opts });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__bk.calls.some(c => c.action === 'auth-me'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForFunction(() => !document.getElementById('page-backroom').classList.contains('hidden'), null, { timeout: 5000 });
  await settle(page);
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
    + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs };
}
// Past the 150ms colour transitions (lessons: getComputedStyle mid-transition reads the old colour).
const settle = page => page.waitForTimeout(450);
const calls = (page, action) => page.evaluate(a => window.__bk.calls.filter(c => c.action === a), action);
const text = (page, sel) => page.evaluate(s => { const n = document.querySelector(s); return n ? n.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const visibleTabs = page => page.evaluate(() => [...document.querySelectorAll('#bk-tabs .bk-tab')].filter(t => !t.hidden).map(t => t.id.replace('bk-tab-', '')));
const tab = async (page, t) => { await page.click('#bk-tab-' + t); await settle(page); };
const dialogText = page => page.evaluate(() => { const d = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(x => x.style.zIndex === '99999'); return d ? d.textContent : null; });
async function answer(page, yes) {
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some(x => x.style.zIndex === '99999'), null, { timeout: 4000 });
  const t = await dialogText(page);
  await page.evaluate(y => { const d = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(x => x.style.zIndex === '99999');
    const bs = [...d.querySelectorAll('button')]; (y ? bs[bs.length - 1] : bs[0]).click(); }, yes);
  await settle(page);
  return t;
}

// Every visible text node in the page: its painted colour against the ground composited under it
// from <html> down. A wash painted as a gradient over a colour (.bk-strip) counts as a layer.
async function contrast(page, label) {
  const rows = await page.evaluate(() => {
    const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
    const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const ground = elm => {
      const chain = []; for (let n = elm; n; n = n.parentElement) chain.unshift(n);
      let g = [255, 255, 255, 1];
      for (const n of chain) {
        const cs = getComputedStyle(n), bg = rgba(cs.backgroundColor);
        if (bg[3] > 0) g = over(bg, g);
        const im = cs.backgroundImage.match(/linear-gradient\((rgba?\([^)]+\))/);
        if (im) g = over(rgba(im[1]), g);
      }
      return g;
    };
    const out = [], seen = new Set();
    const root = document.getElementById('page-backroom');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t; (t = walker.nextNode());) {
      if (!t.textContent.trim()) continue;
      const elm = t.parentElement;
      if (seen.has(elm) || elm.closest('style,script,[hidden],.hidden,.skel')) continue;
      seen.add(elm);
      const r = elm.getBoundingClientRect();
      if (!r.width || !r.height || elm.closest(':disabled')) continue;
      let op = 1; for (let n = elm; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
      if (op < 1) continue;
      if (getComputedStyle(elm).visibility === 'hidden') continue;
      const g = ground(elm), fg = over(rgba(getComputedStyle(elm).color), g);
      out.push({ t: t.textContent.trim().slice(0, 40), cls: elm.className && String(elm.className).slice(0, 30), r: ratio(fg, g) });
    }
    // Placeholders paint too.
    for (const inp of root.querySelectorAll('input[placeholder]')) {
      if (inp.value || inp.disabled || !inp.getBoundingClientRect().width || inp.closest('[hidden]')) continue;
      const g = ground(inp), fg = over(rgba(getComputedStyle(inp, '::placeholder').color), g);
      out.push({ t: 'placeholder ' + inp.placeholder, cls: 'input', r: ratio(fg, g) });
    }
    return out;
  });
  const worst = rows.reduce((a, x) => (!a || x.r < a.r ? x : a), null);
  const bad = rows.filter(x => x.r < 4.5);
  check(rows.length > 10 && !bad.length, `${label}: ${rows.length} texts ≥ 4.5:1${bad.length ? ' — FAILING ' + JSON.stringify(bad.slice(0, 4)) : ''}`);
  if (worst) measured.push(`${label.padEnd(36)} lowest ${worst.r.toFixed(2)}:1 (${worst.t})`);
}
async function noSideways(page, label) {
  const o = await page.evaluate(() => {
    const se = document.scrollingElement, ms = document.getElementById('main-scroll');
    const wide = [...document.querySelectorAll('#page-backroom *')].filter(n => {
      if (n.closest('.bk-tscroll,.bk-tabs,[hidden]')) return false;
      const r = n.getBoundingClientRect(); return r.width && r.right > innerWidth + 1;
    }).slice(0, 3).map(n => n.className || n.tagName);
    return { doc: se.scrollWidth - se.clientWidth, ms: ms ? ms.scrollWidth - ms.clientWidth : 0, wide };
  });
  check(o.doc <= 1 && o.ms <= 1 && !o.wide.length, `${label}: no sideways scroll at 390px (${JSON.stringify(o)})`);
}

// ── 1. Paint: every tab, three themes, phone and desktop ─────────────────
for (const theme of ['light', 'dark', 'oled']) for (const vp of [PHONE, DESK]) {
  const w = vp.width;
  await section(`1. paint [${theme} ${w}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme, vp, opts: { submitted: true } });
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    // The hard cells: an amber (changed) one with its placeholder, a note open, the strip.
    const id = await page.evaluate(() => Object.entries(window.__bk.subs.BL1.counts).find(([, v]) => v > 0)[0]);
    await page.fill(`#bk-pane-count [data-bk-in="${id}"]`, '');
    await page.locator('#bk-pane-count [data-bk-note="2"]:visible').first().click();
    await settle(page);
    check(await page.evaluate(i => document.querySelector(`#bk-pane-count [data-bk-row="${i}"] .bk-stp`).classList.contains('edit'), id),
      `[${theme} ${w}] a cleared cell on a submitted count is amber (changed)`);
    await contrast(page, `[${theme} ${w}] This week`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-count.png`), fullPage: true });
    if (vp === PHONE) await noSideways(page, `[${theme}] This week`);
    for (const t of ['log', 'all', 'setup']) {
      await tab(page, t);
      await page.waitForSelector(`#bk-pane-${t} .bk-panel .bk-bar`);
      if (t === 'all') await page.waitForSelector('#bk-pane-all .bk-st');
      if (t === 'log') await page.waitForSelector('#bk-pane-log table');
      if (t === 'setup') {
        // Every Setup state on screen at once: added (amber + New), removing (struck), putting back.
        await page.click('[data-bk-ed="add"]'); await page.fill('[data-bk-edname]', 'Electronics'); await page.click('[data-bk-ed="addgo"]');
        await page.click('[data-bk-ed="add"]'); await page.click('[data-bk-edrm="c6"]'); await page.click('[data-bk-edrestore="c9"]');
        await settle(page);
      }
      await contrast(page, `[${theme} ${w}] ${t}`);
      if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-${t}.png`), fullPage: true });
      if (vp === PHONE) await noSideways(page, `[${theme}] ${t}`);
    }
    await tab(page, 'all');
    await page.click('[data-bk-view="weeks"]');
    await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
    await contrast(page, `[${theme} ${w}] all › by week`);
    if (vp === PHONE) await noSideways(page, `[${theme}] all › by week`);
    // The tab strip lives on the app bar (a Tailwind ground), measured too.
    const tabs = await page.evaluate(() => {
      const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
      const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
      const bar = document.querySelector('#page-backroom > .sticky');
      const g = rgba(getComputedStyle(bar).backgroundColor);
      return [...document.querySelectorAll('#bk-tabs .bk-tab:not([hidden])')].map(t => { const c = rgba(getComputedStyle(t).color);
        const [x, y] = [lum(c), lum(g)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); });
    });
    check(tabs.length === 4 && tabs.every(r => r >= 4.5), `[${theme} ${w}] the four tabs read ≥ 4.5:1 on the app bar (${tabs.map(r => r.toFixed(2))})`);
    check(!errs.length, `[${theme} ${w}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

// ── 2-4. The count form: steppers, groups, draft, submit, edit after submit ──
await section('2-4. count form (manager, phone)', async () => {
  const { ctx, page, errs } = await open({ who: MANAGER });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log"]', 'a manager has This week and Log, nothing else');
  check(await page.isVisible('#bk-store-one') && !(await page.isVisible('#bk-store')), 'one store: its name, no picker');
  check(/^Due today/.test(await text(page, '#bk-tab-count-n')), `the tab says "Due today" (${await text(page, '#bk-tab-count-n')})`);
  check(/Due today by 11:59 PM/.test(await text(page, '#bk-pane-count .bk-strip')), 'the strip says when it is due, in Eastern');
  const plus = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-step="1"]`);
  const minus = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-step="-1"]`);
  const val = id => page.inputValue(`#bk-pane-count [data-bk-in="${id}"]`);
  const tot = () => text(page, '[data-bk-tot]');
  await plus(1); await plus(1);
  check(await val('1') === '2' && await tot() === '2', 'two taps on + make 2, and the total follows');
  await minus(1);
  check(await val('1') === '1' && await tot() === '1', '− takes one off');
  await minus(3);
  check(await val('3') === '0', '− on a blank enters 0 (counted, none there)');
  check(await page.evaluate(() => document.querySelector('[data-bk-row="1"] .bk-stp').className) === 'bk-stp set', 'an entered cell is "set"');
  check(await page.evaluate(() => document.querySelector('[data-bk-row="4"] .bk-stp').className) === 'bk-stp blank', 'a blank one is "blank"');
  // 🔑 The group waits for all of its categories.
  const grp = () => page.evaluate(() => { const g = document.querySelector('[data-bk-grp="1,2,3"]');
    return { sub: g.querySelector('[data-bk-gsub]').textContent, chg: g.querySelector('[data-bk-gchg]').textContent }; });
  let g = await grp();
  check(g.sub === '—' && g.chg === '2 of 3', `half a group shows no subtotal, only "2 of 3" (${JSON.stringify(g)})`);
  await page.fill('#bk-pane-count [data-bk-in="2"]', '7');
  g = await grp();
  check(g.sub === '8' && /^([+−]\d+|0)$/.test(g.chg), `the whole group shows its subtotal and change (${JSON.stringify(g)})`);
  await page.fill('#bk-pane-count [data-bk-in="5"]', '4a2');
  check(await val('5') === '42', 'only digits get in');
  check(await tot() === '50', `the total is every entered cell (${await tot()})`);
  // Draft: survives a reload, keyed by store and due date.
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('bk-draft:BL4:2026-12-07') || 'null'));
  check(draft && draft.vals['5'] === '42' && draft.vals['1'] === '1', 'the draft is in localStorage as bk-draft:BL4:2026-12-07');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__bk.calls.some(c => c.action === 'auth-me'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await val('5') === '42' && await val('2') === '7' && await tot() === '50', '🔑 after a reload every typed number is back');
  // Second render: away to the Log and back keeps them.
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  await tab(page, 'count');
  check(await val('5') === '42' && await tot() === '50', 'Log and back: still there (second render)');
  await page.locator('#bk-pane-count [data-bk-note="8"]:visible').first().click();
  await page.fill('#bk-n-8', 'Three are "gaylords"');
  // Submit: the sheet says the total and the blanks.
  await page.click('[data-bk-act="submit"]');
  const sheet = await answer(page, true);
  check(/50 pallets for Monday, Dec 7\. 7 categories are blank and will be saved as 0\./.test(sheet || ''), `the Submit sheet states the total and the blanks (${(sheet || '').slice(0, 140)})`);
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  const sent = (await calls(page, 'backroom-submit')).pop();
  check(sent && sent.body.store === 'BL4' && sent.body.due === '2026-12-07' && sent.body.counts['5'] === 42 && !('4' in sent.body.counts)
    && sent.body.notes['8'] === 'Three are "gaylords"', `the POST carries the numbers, blanks left out, and the note whole (${JSON.stringify(sent && sent.body).slice(0, 160)})`);
  check(await page.evaluate(() => localStorage.getItem('bk-draft:BL4:2026-12-07')) === null, 'the draft is gone once it is sent');
  check((await calls(page, 'backroom-count')).length >= 2, 'the count is read back after the submit');
  check(!(await page.isVisible('#bk-tab-count-n')), 'a submitted count takes the "Due today" badge away');
  const save = '[data-bk-act="submit"]';
  check(await text(page, save) === 'Save changes' && await page.isDisabled(save), 'after it is sent: "Save changes", off until something changes');
  await plus(6);
  check(await page.evaluate(() => document.querySelector('[data-bk-row="6"] .bk-stp').classList.contains('edit')) && !(await page.isDisabled(save))
    && await page.isVisible('[data-bk-dirtynote]'), 'a change after submitting turns amber, says so, and switches Save on');
  await minus(6);
  check(await page.isDisabled(save) && !(await page.isVisible('[data-bk-dirtynote]')), 'taking it back to what was sent switches Save off again');
  // A refusal reads back the worker's own sentence, and keeps the numbers.
  await plus(6);
  await page.evaluate(() => { window.__bk.submitFail = { status: 409, code: 'SUBMITTED_LATE_ADMIN_ONLY',
    error: 'This count was submitted and the deadline has passed. An admin can still change it.' }; });
  await page.click(save); await answer(page, true);
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Not sent\. This count was submitted and the deadline has passed\. An admin can still change it\./.test(await text(page, '#bk-pane-count .bk-strip.bad')),
    "a refusal shows the worker's own sentence");
  check(await page.evaluate(() => document.querySelector('[data-bk-row="6"] .bk-stp').classList.contains('edit')), '...and the change is still on screen');
  // ALREADY_SUBMITTED: the error, then their count read back, our numbers still marked changed.
  const before = (await calls(page, 'backroom-count')).length;
  await page.evaluate(() => { window.__bk.submitFail = { status: 409, code: 'ALREADY_SUBMITTED', error: 'Someone submitted this count a moment ago. Reload to see it.' }; });
  await page.click(save); await answer(page, true);
  await page.waitForFunction(n => window.__bk.calls.filter(c => c.action === 'backroom-count').length > n, before, { timeout: 4000 });
  await settle(page);
  check(/Someone submitted this count a moment ago/.test(await text(page, '#bk-pane-count .bk-strip.bad') || ''), 'ALREADY_SUBMITTED shows the worker\'s sentence…');
  check(true, '…and reads the count back');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 5. States: closed, late, read-only, not set up, failed + Retry ────────
await section('5. states', async () => {
  let { ctx, page } = await open({ who: MANAGER, opts: { state: 'closed' } });
  await page.waitForSelector('#bk-pane-count .bk-empty');
  check(/Opens Sunday, Dec 6\./.test(await text(page, '#bk-pane-count .bk-strip')), `closed: "Opens Sunday, Dec 6." (${await text(page, '#bk-pane-count .bk-strip')})`);
  check(/Not open yet/.test(await text(page, '#bk-pane-count .bk-empty')) && !(await page.$('[data-bk-act="submit"]')), '...an empty state and no form');
  check(/^Opens Sun$/.test(await text(page, '#bk-tab-count-n')), 'the tab says "Opens Sun"');
  await page.click('[data-bk-go="log"]'); await settle(page);
  check(await page.getAttribute('#bk-tab-log', 'aria-selected') === 'true', 'its button goes to the Log');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { state: 'late' } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(/Overdue\./.test(await text(page, '#bk-pane-count .bk-strip.bad')) && await text(page, '[data-bk-act="submit"]') === 'Submit late count',
    'late: the bad strip, and "Submit late count"');
  check(await text(page, '#bk-tab-count-n') === 'Overdue', 'the tab says Overdue');
  await page.click('[data-bk-act="submit"]');
  check(/It will show as Late in the log\./.test(await answer(page, false) || ''), 'the sheet warns it will show as Late');
  await ctx.close();
  ({ ctx, page } = await open({ who: { ...ASSOC, pages: { backroom: 'view' } } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  const ro = await page.evaluate(() => ({ inputs: [...document.querySelectorAll('#bk-pane-count input')].every(i => i.disabled),
    steps: [...document.querySelectorAll('#bk-pane-count [data-bk-step]')].every(b => b.disabled), submit: !!document.querySelector('[data-bk-act="submit"]') }));
  check(ro.inputs && ro.steps && !ro.submit, `a view-only grant: every input and stepper disabled, no Submit (${JSON.stringify(ro)})`);
  check(/Read only\. Your account can see this count but not change it\./.test(await text(page, '#bk-pane-count') || ''), '...with the reason');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { notMigrated: true } }));
  await page.waitForSelector('#bk-pane-count .bk-strip');
  check(/Backroom Inventory isn't set up yet/.test(await text(page, '#bk-pane-count .bk-strip')), '503 NOT_MIGRATED: "isn\'t set up yet", not an error');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { failCount: 1 } }));
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Couldn't load this week's count\. D1 is having a moment/.test(await text(page, '#bk-pane-count .bk-strip.bad')), 'a failed load says so, with the reason');
  await page.click('[data-bk-retry="count"]');
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(true, 'Retry loads it');
  // A 200 that lacks the count is a fault, said as one, never a crash.
  const { ctx: c3, page: p3, errs: e3 } = await open({ who: ADMIN, opts: { bare: true } });
  await p3.waitForSelector('#bk-pane-count .bk-strip.bad');
  for (const t of ['log', 'all', 'setup']) { await tab(p3, t); await p3.waitForSelector(`#bk-pane-${t} .bk-strip.bad`); }
  check(/not in the shape this page expects/.test(await text(p3, '#bk-pane-setup .bk-strip.bad')) && !e3.length,
    `an empty 200 on every tab reads as a fault, with no page error (${e3.slice(0, 1)})`);
  await c3.close();
  // Loading: a slow answer shows a placeholder, then the form.
  await page.evaluate(() => { window.__bk.delay = 800; });
  await tab(page, 'log');
  check(/Loading…/.test(await text(page, '#bk-pane-log') || ''), 'a slow answer reads "Loading…"');
  await page.waitForSelector('#bk-pane-log table', { timeout: 4000 });
  await ctx.close();
});

// ── 6. Second render: stores, tabs, weeks, views, Setup (admin, desktop) ──
await section('6. second render (admin)', async () => {
  const { ctx, page, errs } = await open({ who: ADMIN, vp: DESK });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log","all","setup"]', 'an admin has This week, Log, All stores, Setup — in that order');
  check(await page.isVisible('#bk-store'), 'and a store picker');
  check(/You're counting for Coliseum; the log will say an admin did\./.test(await text(page, '#bk-pane-count .bk-strip')), 'counting for a store says so');
  await page.selectOption('#bk-store', 'BL4');
  await page.waitForFunction(() => /Dupont/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  check(/Backroom count · Dupont/.test(await text(page, '#bk-pane-count .bk-ttl')), 'switching store redraws the form for that store');
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.selectOption('#bk-store', 'BL1'); await page.waitForFunction(() => /Coliseum/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  await page.selectOption('#bk-store', 'BL4'); await page.waitForFunction(() => /Dupont/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  check(await page.inputValue('#bk-pane-count [data-bk-in="1"]') === '1', 'and back again: the draft for that store is still there');
  // Log, both lengths, and a table that is aligned the way it reads.
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(/Week by week · Dupont/.test(await text(page, '#bk-pane-log .bk-ttl')), 'the Log follows the picked store');
  const heads = () => page.evaluate(() => document.querySelectorAll('#bk-pane-log thead th').length);
  check(await heads() === 10, `8 weeks: category + 8 + change columns (${await heads()})`);
  await page.click('[data-bk-weeks="13"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 15);
  check((await calls(page, 'backroom-log')).pop().url.includes('weeks=13'), '13 weeks asks for 13');
  await page.click('[data-bk-weeks="8"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 10);
  check(true, '...and back to 8 (second render)');
  const al = await page.evaluate(() => { const r = document.querySelector('#bk-pane-log tbody tr:not(.grp)');
    return { first: getComputedStyle(r.cells[0]).textAlign, num: getComputedStyle(r.cells[1]).textAlign, pos: getComputedStyle(r.cells[0]).position,
      bg: getComputedStyle(r.cells[0]).backgroundColor }; });
  check(al.first === 'left' && al.num === 'right' && al.pos === 'sticky' && !/rgba\(.*, 0\)$/.test(al.bg) && al.bg !== 'transparent',
    `first column left, sticky and opaque; figures right (${JSON.stringify(al)})`);
  const logTxt = await text(page, '#bk-pane-log');
  check(/no count/.test(logTxt) && /Missed/.test(logTxt) && /Late/.test(logTxt), 'a missed week says "no count" and Missed, never 0');
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-log tbody td.bk-nc[title="Not on the list that week"]')].length > 0),
    'a category not on an older week\'s list shows —');
  // All stores: a past week, the weeks view, back again; a tile opens that store's log.
  await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
  check(!(await page.isVisible('#bk-acts')), 'All stores has no store picker');
  check(/^\d of 5$/.test(await text(page, '#bk-tab-all-n') || ''), `the All stores tab counts this week's stores (${await text(page, '#bk-tab-all-n')})`);
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-11-30');
  await page.waitForFunction(() => /Monday, Nov 30/.test(document.querySelector('#bk-pane-all .bk-status')?.textContent || ''));
  check((await calls(page, 'backroom-all')).pop().url.includes('due=2026-11-30'), 'a past due date is asked for by date');
  check(/no count/.test(await text(page, '#bk-pane-all table')) && /Missed/.test(await text(page, '#bk-pane-all .bk-stores')), 'a store that missed it reads Missed, and its column "no count"');
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-10-12');
  await page.waitForFunction(() => /Oct 12/.test(document.querySelector('#bk-pane-all .bk-status')?.textContent || ''));
  const indy = await text(page, '#bk-pane-all .bk-st[data-bk-store="BL16"]');
  check(/Not started/.test(indy) && !/Missed|\b0\b/.test(indy), `a week before Backroom Inventory started reads "Not started", never Missed or 0 (${indy})`);
  await page.click('[data-bk-view="weeks"]'); await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
  check(/of 5 stores/.test(await text(page, '#bk-pane-all tfoot')), 'by week: a partial week says how many stores it adds up');
  await page.click('[data-bk-view="cat"]'); await page.waitForSelector('#bk-pane-all thead th.bk-edge');
  check(/Every store, by category/.test(await text(page, '#bk-pane-all')), '...and back to by category (second render)');
  await page.click('#bk-pane-all .bk-st[data-bk-store="BL14"]');
  await page.waitForFunction(() => /Battle Creek/.test(document.querySelector('#bk-pane-log .bk-ttl')?.textContent || ''), null, { timeout: 4000 });
  check(await page.inputValue('#bk-store') === 'BL14', 'a store tile opens its log, and the picker follows');
  // Setup: add (own row, into a group, a new group), remove, put back, restore, save.
  await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup .bk-ed-row');
  check(/it opens Sunday, Dec 13/.test(await text(page, '#bk-pane-setup .bk-status')), `Setup names when the next count opens (${(await text(page, '#bk-pane-setup .bk-status')).slice(0, 120)})`);
  check(/Removed from Dec 14/.test(await text(page, '#bk-pane-setup')) && /From Dec 14/.test(await text(page, '#bk-pane-setup')), 'saved changes waiting for the next count are marked');
  await page.click('[data-bk-ed="add"]');
  await page.fill('[data-bk-edname]', 'Pet');
  await page.click('[data-bk-ed="addgo"]');
  check(/There is already a category called Pet/.test(await text(page, '[data-bk-ederr]')), 'a name already in use is refused before saving');
  await page.fill('[data-bk-edname]', 'Electronics');
  await page.selectOption('[data-bk-edgrp]', '__new');
  check(await page.isVisible('[data-bk-ednewf]'), '"A new group…" asks for its name');
  await page.fill('[data-bk-ednewgrp]', 'Hardlines');
  await page.press('[data-bk-ednewgrp]', 'Enter'); await settle(page);
  await page.click('[data-bk-ed="add"]'); await page.fill('[data-bk-edname]', 'Toys'); await page.selectOption('[data-bk-edgrp]', 'Home');
  await page.click('[data-bk-ed="addgo"]'); await settle(page);
  await page.click('[data-bk-edrm="c6"]'); await page.click('[data-bk-edrm="c7"]'); await page.click('[data-bk-edback="c7"]');
  await page.click('[data-bk-edrestore="c9"]'); await settle(page);
  const foot = await text(page, '#bk-pane-setup .bk-foot-acts .bk-tot-d');
  check(foot === '2 categories added, 1 removed, 1 put back. Not saved yet.', `the draft counts itself (${foot})`);
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-setup .bk-ed-row.rm .bk-ed-nm')].map(n => n.textContent).join('|')) === 'Furniture',
    'Removing is struck through, Put back un-strikes');
  await page.click('[data-bk-ed="save"]');
  const sheet = await answer(page, true);
  check(/2 categories added, 1 removed, 1 put back\. The new list is used from the next count, due Monday, Dec 14, which opens Sunday, Dec 13\. This week's count and every past week keep the list they were counted with\./.test(sheet || ''),
    `the Save sheet says when it applies and that past weeks keep theirs (${(sheet || '').slice(0, 200)})`);
  await page.waitForFunction(() => /Saved\./.test(document.querySelector('#bk-pane-setup .bk-strip')?.textContent || ''));
  const post = (await calls(page, 'backroom-categories')).filter(c => c.method === 'POST').pop();
  check(post && JSON.stringify(post.body) === JSON.stringify({ add: [{ name: 'Electronics', group: 'Hardlines' }, { name: 'Toys', group: 'Home' }], retire: [6], restore: [9] }),
    `the POST is the diff (${JSON.stringify(post && post.body)})`);
  check(await text(page, '#bk-pane-setup .bk-foot-acts .bk-tot-d') === 'No changes.', 'after saving, the list is the server\'s and nothing is pending');
  await tab(page, 'count'); await tab(page, 'setup');
  check(/Saved\./.test(await text(page, '#bk-pane-setup .bk-strip') || '') && /Electronics/.test(await text(page, '#bk-pane-setup')), 'Setup survives a tab switch');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 7. Executive and associate ───────────────────────────────────────────
await section('7. executive (read-only)', async () => {
  const { ctx, page, errs } = await open({ who: EXEC, vp: DESK });
  await page.waitForSelector('#bk-pane-all .bk-st');
  check(JSON.stringify(await visibleTabs(page)) === '["all","log"]', 'an executive has All stores and Log only');
  check(await page.getAttribute('#bk-tab-all', 'aria-selected') === 'true', '...and opens on All stores');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(await page.isVisible('#bk-store'), 'the Log has a picker over their stores');
  await page.evaluate(() => window.bkSetTab('count')); await settle(page);
  await page.evaluate(() => window.bkSetTab('setup')); await settle(page);
  const none = await page.evaluate(() => ({ submit: !!document.querySelector('[data-bk-act="submit"]'), setup: !document.getElementById('bk-pane-setup').hidden,
    count: !document.getElementById('bk-pane-count').hidden, inputs: document.querySelectorAll('#page-backroom input:not([disabled])').length }));
  check(!none.submit && !none.setup && !none.count && none.inputs === 0, `🛑 no Submit, no Setup, no count form, even asked for directly (${JSON.stringify(none)})`);
  check(!(await calls(page, 'backroom-count')).length && !(await calls(page, 'backroom-categories')).length, '...and it never asks for them');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});
await section('7. associate', async () => {
  const { ctx, page, errs } = await open({ who: ASSOC });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log"]', 'an associate with the page has This week and Log');
  const nav = await page.evaluate(() => ({ side: !document.getElementById('nav-backroom').classList.contains('hidden'),
    group: !document.getElementById('nav-inventory-group').classList.contains('hidden'),
    bar: !document.getElementById('bn-backroom').classList.contains('hidden'),
    lit: document.getElementById('bn-backroom').classList.contains('text-accent-green') }));
  check(nav.side && nav.group && nav.bar && nav.lit, `...in the sidebar, and on the phone bar, lit (${JSON.stringify(nav)})`);
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.click('[data-bk-act="submit"]'); await answer(page, true);
  await page.waitForFunction(() => /Submitted by Taylor S \(associate\)/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  check(true, 'an associate submits, and the strip says an associate did');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  // No grant: no page, and the router refuses it.
  const { ctx: c2, page: p2 } = await open({ who: { ...ASSOC, pages: { 'bin-dump': 'edit' } } }).catch(() => ({}));
  if (p2) { check(false, 'an associate without the grant reached the page'); await c2.close(); }
  else check(true, '🛑 an associate without the grant cannot open the page');
});

// ── 8. Quotes: shown whole, no attribute injected ────────────────────────
await section('8. quotes', async () => {
  const { ctx, page } = await open({ who: MANAGER, vp: DESK });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await page.evaluate(() => !document.querySelector('[data-pwned]')), '🛑 a category named x" data-pwned="1 adds no attribute');
  check(/TV 55" & up/.test(await text(page, '#bk-pane-count .bk-cnt')) && /x" data-pwned="1/.test(await text(page, '#bk-pane-count .bk-cnt')), '...and both names show whole');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(await page.evaluate(() => !document.querySelector('[data-pwned]')), '...in the Log too');
  await ctx.close();
});

await b.close();
srv.close();
if (measured.length) console.log('Painted contrast (lowest per surface):\n  ' + measured.join('\n  '));
const bad = results.filter(r => !r[0]);
for (const [okk, m] of results) if (!okk) console.log('  FAIL ' + m);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
