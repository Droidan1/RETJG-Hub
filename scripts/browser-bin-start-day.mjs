// Store Settings › Bin weeks and start day, and Bin Tickets › Sale days, in a real browser against the REAL worker
// (worker.fetch on real sqlite), so the page and the server cannot disagree about a field, a date or a refusal.
//
//   bash scripts/build.sh < /dev/null && PLAYWRIGHT_CHROMIUM=… node scripts/browser-bin-start-day.mjs
//
// What it pins (Brian, 2026-12-24: any day of the week, for the ticket sale and for the bin start):
// - a closed Friday: the page says what customers would see, the start moves, the prices and the ticket sale go with it
// - a new start day: the first start, what will happen, then the ladder counts from it
// - every store on the website at once, and which ones could not
// - picked sale days, what the next sales would be, and a reserved day that stays
// - 🛑 saving one panel never drops what is typed in the other
// - both themes and a 390 px phone: contrast (computed, not looked at), no sideways scroll, 44 px controls
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, req } from './lib/worker-harness.mjs';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('\ndist/ is missing. Run `bash scripts/build.sh < /dev/null` first.\n'); process.exit(2); }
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

// Wednesday, December 23, 2026, 10 AM Eastern, moving on at its own speed: here and in the page.
const START = Date.parse('2026-12-23T15:00:00Z'), realNow = Date.now, T0 = realNow();
const worker = await loadWorker(repo);
Date.now = () => START + (realNow() - T0);
globalThis.fetch = async (u) => { throw new Error('outbound fetch blocked: ' + String(u).slice(0, 60)); };

const all = (price) => [{ from: '00:00', price }];
const PRICES = { fri: [{ from: '00:00', price: 12 }, { from: '14:00', price: 9 }], sat: all(6), sun: all(4), mon: all(2), tue: all(1), wed: all(0.5) };
const HOURS = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(d => [d, { open: '09:00', close: '20:00' }]));
const SITE = ['BL1', 'BL4', 'BL14', 'BL16'];   // on the website; BL2 has no settings at all
function fresh({ saleDays = null } = {}) {
  const { db, env } = makeEnv(repo);
  for (const m of ['093', '107', '108']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
  applyMigrationAlters(db, repo);
  const ss = db.prepare("INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at) VALUES (?, 'America/New_York', '{}', ?, ?, '{}', 1, 1, 'x')");
  for (const s of SITE) ss.run(s, JSON.stringify(HOURS), JSON.stringify(PRICES));
  db.prepare("INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, sale_days, revision, updated_at) VALUES ('BL1', 1, 50, 2, 1, '16:00', '08:30', '08:45', ?, 1, 'x')").run(saleDays && JSON.stringify(saleDays));
  const off = db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_by, created_at) VALUES (?, '2026-12-25', 1, 'x', 'x')");
  for (const s of SITE) off.run(s);
  return { db, env };
}
// A sale somebody holds spots for: its row, as a reservation leaves it.
const reserveOn = (db, store, date, n) => {
  db.prepare("INSERT OR IGNORE INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, revision, updated_at) VALUES (?, 1, 50, 2, 1, '16:00', '08:30', '08:45', 1, 'x')").run(store);
  db.prepare("INSERT INTO ticket_events (store, event_date, capacity, max_per_order, line_by, sales_open_at, sales_close_at, status, revision, created_at, updated_at) VALUES (?, ?, 50, 2, '08:45', '2026-12-20T21:00:00.000Z', ?, 'on_sale', 1, 'x', 'x')").run(store, date, `${date}T13:30:00.000Z`);
  const id = db.prepare('SELECT id FROM ticket_events WHERE store = ? AND event_date = ?').get(store, date).id;
  const cols = db.prepare('PRAGMA table_info(ticket_orders)').all();
  const val = { event_id: id, store, qty: n, status: 'confirmed', code: 'AB12CD', name: 'Pat Smith', email: 'pat@example.com' };
  const need = cols.filter(c => c.name in val || (c.notnull && c.dflt_value === null && !c.pk));
  db.prepare(`INSERT INTO ticket_orders (${need.map(c => c.name)}) VALUES (${need.map(() => '?')})`).run(...need.map(c => c.name in val ? val[c.name] : /INT/i.test(c.type) ? 0 : `x-${c.name}`));
};

const BL = [{ id: 'bl', name: 'Bargain Lane' }];
const ADMIN = { user: 'u-admin', who: { authenticated: true, email: 'a@example.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: BL } };
const MANAGER = { user: 'u-mgr1', who: { authenticated: true, email: 'm@example.com', name: 'Cole', role: 'manager', stores: ['BL1'], pages: {}, businesses: BL } };
const REAL = /^(store-settings|store-override-|ticket-|bin-previews$)/;   // answered by the worker; anything else is refused
const b = await chromium.launch({ executablePath: CHROME });
async function open(go, { as = ADMIN, dark = true, phone = false, env: e = fresh() } = {}) {
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  const page = await ctx.newPage(), errs = [], posts = [];
  page.on('pageerror', x => errs.push(String(x)));
  await page.route(x => !x.href.startsWith(ORIGIN), async r => {
    const q = r.request(), u = new URL(q.url()), action = u.searchParams.get('action') || '';
    const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type' };
    if (u.hostname !== 'api.retjghub.com') return r.abort();
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const json = (status, body) => r.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body });
    if (action === 'auth-me') return json(200, JSON.stringify(as.who));
    if (!REAL.test(action)) return json(403, '{"error":"Forbidden"}');
    const body = q.postData() ? JSON.parse(q.postData()) : undefined;
    if (body) posts.push({ action, body });
    if (page.hold) await page.hold;
    const res = await worker.fetch(req('/' + u.search, { user: as.user, method: q.method(), body }), e.env, { waitUntil() {}, passThroughOnException() {} });
    if (body) page.last = res.status;
    return json(res.status, await res.text());
  });
  await page.addInitScript(({ dark, at }) => {
    const D = Date, t0 = D.now(), now = () => at + (D.now() - t0);
    window.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(now()); } static now() { return now(); } };
    try { localStorage.setItem('darkMode', String(dark)); for (const k of ['bioPromptDismissed', 'coachTipsDisabled', 'ptrHintShown', 'swipeBackHintShown']) localStorage.setItem(k, '1');
      sessionStorage.setItem('retjg.activeBusiness', 'bl'); } catch (x) {}
  }, { dark, at: Date.now() });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.navigateToPage && document.getElementById('nav-bin-tickets') && !document.querySelector('#nav-bin-tickets.hidden'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.evaluate(p => window.navigateToPage(p), go);
  await page.waitForSelector({ 'store-settings': '#sst-weeks tbody tr', 'bin-tickets': '#tk-fridays tbody tr', 'bin-preview': '#bp-list .bp-legend' }[go], { timeout: 10000 });
  await settle(page);
  if (go === 'store-settings') { await page.selectOption('#sst-store', 'BL1'); await settle(page); await page.waitForSelector('#sst-weeks tbody tr'); }   // it opens on Dupont
  return Object.assign(page, { errs, posts, db: e.db, t: `${phone ? 'phone' : 'desktop'} ${dark ? 'dark' : 'light'}`, done: () => ctx.close() });
}
const settle = page => page.waitForTimeout(350);
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? null, sel);
const tap = async (page, sel) => { await page.click(sel); await settle(page); };
const wk = u => `#sst-weeks tr[data-usual="${u}"]`;
const under = (page, sel) => page.evaluate(s => { const n = document.querySelector(s)?.nextElementSibling; return n && /msgrow/.test(n.className) ? n.textContent.trim() : ''; }, sel);
const sale = d => `#tk-fridays tr[data-key="BL1|${d}"]`;
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${page.t.replace(' ', '-')}.png`), fullPage: true }) : null;
const rows = (page, sel) => page.$$eval(sel, r => r.map(x => x.querySelector('.k').textContent.trim()));
const tiles = (page, u) => page.$$eval(`${wk(u)} .sst-tiles li`, l => l.map(x => [...x.childNodes].map(n => n.textContent.trim()).join(' ')));

const LOOK = ({ scope, phone }) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const parse = s => (String(s).match(/[\d.]+/g) || []).map(Number);
  const over = (f, g) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + g[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255]; const st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.length < 3) continue; const a = c.length > 3 ? c[3] : 1; if (!a) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const low = []; let n = 0, worst = 99;
  for (const el of document.querySelectorAll(`${scope} *`)) {
    const own = [...el.childNodes].some(x => x.nodeType === 3 && x.textContent.trim()), field = /^(INPUT|SELECT)$/.test(el.tagName) && !/checkbox|radio/.test(el.type);
    if ((!own && !field) || el.closest('style,option') || !el.getClientRects().length || el.closest(':disabled')) continue;
    const g = ground(el), [x, y] = [lum(over(parse(getComputedStyle(el).color), g)), lum(g)].sort((p, q) => q - p), r = (x + 0.05) / (y + 0.05);
    n++; worst = Math.min(worst, r); if (r < 4.5) low.push(`${r.toFixed(2)}:1 "${(el.value || el.textContent).trim().slice(0, 24)}"`);
  }
  const vis = [...document.querySelectorAll(`${scope} button, ${scope} input, ${scope} select`)].filter(e => e.getClientRects().length);
  const box = e => (e.closest('label') && /checkbox|radio/.test(e.type) ? e.closest('label') : e).getBoundingClientRect(), nm = e => (e.getAttribute('aria-label') || e.textContent || e.id).trim().slice(0, 30);
  return { n, worst: worst.toFixed(2), low, sw: document.documentElement.scrollWidth - innerWidth,
    inner: [...document.querySelectorAll(`${scope}, ${scope} .bp-tblwrap, ${scope} .tk-tblwrap`)].filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1).map(e => e.id || e.className),
    past: vis.filter(e => box(e).right > innerWidth + 1 || box(e).left < -1).map(nm),
    small: phone ? vis.filter(e => !/checkbox|radio/.test(e.type) && box(e).height < 43.5).map(nm) : [],
    unnamed: vis.filter(e => !(e.getAttribute('aria-label') || e.textContent.trim() || e.closest('label'))).map(e => e.outerHTML.slice(0, 60)) };
};
async function look(page, scope, when) {
  const r = await page.evaluate(LOOK, { scope, phone: /phone/.test(page.t) });
  check(r.n > 0 && !r.low.length, `[${page.t}] ${when}: ${scope} clears 4.5:1 (${r.n} texts, worst ${r.worst}:1) ${r.low.slice(0, 5).join(' · ')}`);
  check(r.sw <= 0 && !r.inner.length && !r.past.length, `[${page.t}] ${when}: ${scope} fits, no sideways scroll ${JSON.stringify([r.sw, r.inner, r.past])}`);
  check(!r.small.length && !r.unnamed.length, `[${page.t}] ${when}: ${scope} controls are named${/phone/.test(page.t) ? ' and 44 px tall' : ''} ${JSON.stringify([r.small, r.unnamed])}`);
}
const jobs = [];
const section = (name, fn) => jobs.push(async () => {
  const live = [], o = async (...a) => { const p = await open(...a); live.push(p); return p; };
  try { await fn(o); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n').slice(0, 2).join(' ')}`); }
  for (const p of live) { check(!p.errs.length, `${name}: no page errors ${JSON.stringify(p.errs.slice(0, 2))}`); await p.done(); }
});

// ── 1. Both panels, moved and changed, in each theme and width ──
for (const phone of [false, true]) for (const dark of [true, false]) section(`1 ${phone} ${dark}`, async o => {
  const p = await o('store-settings', { phone, dark });
  check(await p.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${p.t}] the theme under test`);
  eq(await rows(p, '#sst-weeks tbody tr[data-usual]'), ['Fri Dec 18Ticket sale', 'Fri Dec 25Ticket sale', 'Fri Jan 1Ticket sale', 'Fri Jan 8Ticket sale'], `[${p.t}] this week and three more, with their ticket sales`);
  check(/New bins every Friday\./.test(await text(p, '#sst-weeks .bp-status')), `[${p.t}] the usual day is said`);
  eq(await tiles(p, '2026-12-25'), ['Fri 25 Closed', 'Sat 26 $6', 'Sun 27 $4', 'Mon 28 $2', 'Tue 29 $1', 'Wed 30 $0.50', 'Thu 31 No bins'], `[${p.t}] a tile a day`);
  check(/Closed on the start day, so customers' first price would be \$6 on Saturday\./.test(await text(p, wk('2026-12-25'))) && /Closed that day/.test(await text(p, `${wk('2026-12-25')} .sst-st`)), `[${p.t}] 🛑 the closed Friday says what customers would see`);
  // 🛑 It said "Change start day", the usual day's own words, and one was pressed for the other (Brian, 2026-12-24).
  eq([...new Set(await p.$$eval('#sst-weeks [data-act="week-edit"]', x => x.map(y => y.textContent.trim())))], ['Move this week'], `[${p.t}] 🛑 a week's button says it moves that week`);
  await tap(p, `${wk('2026-12-25')} [data-act="week-edit"]`);
  eq(await p.$$eval('#sst-to option', x => x.map(y => y.textContent)), ['Pick a day', 'Thu Dec 24', 'Sat Dec 26', 'Sun Dec 27', 'Mon Dec 28'], `[${p.t}] the days are the server's`);
  eq(await p.evaluate(() => document.activeElement.id), 'sst-to', `[${p.t}] the picker has the focus`);
  await look(p, '#sst-weeks', 'a week being moved'); await look(p, '#sst-bins', 'as it opens'); await shot(p, 'weeks-edit');
  await tap(p, '#sst-weeks [data-act="week-save"]');
  check(/Pick the new day first\./.test(await under(p, wk('2026-12-25'))) && !p.posts.length, `[${p.t}] Save with no day picked says so, and sends nothing`);
  await p.selectOption('#sst-to', '2026-12-26'); await tap(p, '#sst-weeks [data-act="week-save"]');
  eq(p.posts, [{ action: 'store-settings-save', body: { store: 'BL1', expectedRevision: 1, binMove: { usual: '2026-12-25', to: '2026-12-26' } } }], `[${p.t}] Save sends the move, and nothing else`);
  eq(await under(p, wk('2026-12-25')), 'New bins moved from Fri Dec 25 to Sat Dec 26. The ticket sale moved too.', `[${p.t}] and says what moved`);
  check(/Sat Dec 26Moved from Fri Dec 25 · Ticket sale/.test((await text(p, `${wk('2026-12-25')} .k`))), `[${p.t}] the week says where it moved from`);
  eq(await tiles(p, '2026-12-25'), ['Sat 26 $12 / $9', 'Sun 27 $6', 'Mon 28 $4', 'Tue 29 $2', 'Wed 30 $1', 'Thu 31 $0.50'], `[${p.t}] 🛑 the prices follow the start: Saturday opens at day 1's`);
  await look(p, '#sst-weeks', 'after a move'); await shot(p, 'weeks-moved');
  // The usual day, to Sunday.
  await tap(p, '#sst-bins [data-bday="sun"]');
  eq(await p.evaluate(() => [document.activeElement.dataset.bday, document.activeElement.getAttribute('aria-pressed')]), ['sun', 'true'], `[${p.t}] the day pressed keeps the focus`);
  const opt = await p.$$eval('#sst-first option', x => x.map(y => y.textContent));
  check(opt.length > 1 && /^Sun [A-Z][a-z]{2} \d+, in place of [A-Z][a-z]{2} [A-Z][a-z]{2} \d+$/.test(opt[0]), `[${p.t}] the first Sunday, and what it stands in for (${opt[0]})`);
  eq(await p.$$eval('#sst-bins dt', x => x.map(y => y.textContent)), ['Sun · day 1', 'Mon · day 2', 'Tue · day 3', 'Wed · day 4', 'Thu · day 5', 'Fri · day 6', 'Sat · day 7'], `[${p.t}] the prices count from Sunday`);
  eq(await p.$$eval('#sst-bins input[data-k="price"]', x => x.map(y => y.value)), ['12', '9', '6', '4', '2', '1', '0.5'], `[${p.t}] and are the same ladder`);
  check(/^After you save, new bins start: .*Sun Jan \d.*Coliseum's ticket sales move to the same days\.$/.test(await text(p, '#sst-after')), `[${p.t}] what will happen, before saving (${await text(p, '#sst-after')})`);
  await look(p, '#sst-bins', 'a new start day'); await shot(p, 'start-day');
  const first = await p.$eval('#sst-first', x => x.value); p.posts.length = 0;
  await tap(p, '#sst-bins [data-act="save-bins"]');
  eq(p.posts.map(x => x.body), [{ store: 'BL1', expectedRevision: 2, binStart: { day: 'sun', first } }], `[${p.t}] 🛑 Save sends the day and the first start; the prices are the server's to carry over`);
  check(/^Saved\. New bins start every Sunday from Sun Jan \d+\. The ticket sales moved too\.$/.test(await text(p, '#sst-bins .sst-binmsg')), `[${p.t}] and says so (${await text(p, '#sst-bins .sst-binmsg')})`);
  eq(JSON.parse(p.db.prepare("SELECT bin_prices_json AS j FROM store_settings WHERE store = 'BL1'").get().j).sun, PRICES.fri, `[${p.t}] 🛑 day 1's prices are Sunday's in the database`);
  check(/New bins every Sunday, from Sun Jan \d+\./.test(await text(p, '#sst-weeks .bp-status')) && !(await p.$('#sst-bins .bp-dirty')), `[${p.t}] both panels show the new day, nothing left marked as changed`);
  // Bin Tickets follows without anything done there.
  await p.evaluate(() => window.navigateToPage('bin-tickets')); await p.waitForSelector('#tk-fridays tbody tr'); await settle(p);
  const next = await rows(p, '#tk-fridays tbody tr[data-key]');
  check(next[0] === 'Sat Dec 26Moved from Fri Dec 25' && next.slice(1).filter(x => /^Sun /.test(x)).length >= 2, `[${p.t}] 🛑 the ticket sales are on the bin starts (${next.join(', ')})`);
  check(/Every day new bins start \(Fridays now, Sundays from Sun Jan \d+\)\. 50 spots each sale day/.test(await text(p, '#tk-fridays .tk-status')), `[${p.t}] and Bin Tickets says why`);
});

// ── 2. Bin Tickets: the sale days, picked by hand ──
for (const phone of [false, true]) for (const dark of [true, false]) section(`2 ${phone} ${dark}`, async o => {
  const env = fresh(); reserveOn(env.db, 'BL1', '2027-01-01', 3);
  const p = await o('bin-tickets', { phone, dark, env }), S = '#tk-settings ';
  check(await p.$eval('#tk-follow-true', x => x.checked) && !(await p.$eval(S + '.tk-dayrow', x => x.getClientRects().length)), `[${p.t}] following the bin start: no day buttons`);
  eq(await text(p, '#tk-sum'), 'Fridays now. When the bin start moves, the ticket sale moves with it.', `[${p.t}] in words`);
  eq(await text(p, '#tk-eg'), "Friday's sale opens Thursday at 4:00 PM.", `[${p.t}] and when it opens`);
  check(await p.$(`${sale('2026-12-25')} [data-act="to-bins"]`) && !(await p.$(`${sale('2027-01-01')} [data-act="to-bins"]`)) && !(await p.$('#tk-fridays [data-act="day"]')), `[${p.t}] a sale offers "Move the bin start", 🛑 but not one with reservations`);
  await p.click(S + 'label:has(#tk-follow-false)'); await settle(p);
  await tap(p, S + '[data-day="tue"]'); await tap(p, S + '[data-day="sat"]'); await tap(p, S + '[data-day="fri"]');
  eq(await text(p, '#tk-sum'), 'Every Tuesday and Saturday. Each day is its own sale, with its own spots.', `[${p.t}] picked days, in week order`);
  eq(await text(p, '#tk-eg'), "Tuesday's sale opens Monday at 4:00 PM. Saturday's sale opens Friday at 4:00 PM.", `[${p.t}] each day's opening time`);
  await p.waitForFunction(() => /After you save/.test(document.getElementById('tk-after').textContent), null, { timeout: 5000 });
  eq(await text(p, '#tk-after'), 'After you save, the next sales are: Sat Dec 26, Tue Dec 29, Fri Jan 1, Sat Jan 2. Fri Jan 1 stays because 3 spots are reserved.', `[${p.t}] 🛑 the next sales, the reserved one among them, before saving`);
  check(!p.posts.length && p.db.prepare("SELECT sale_days AS d FROM ticket_settings WHERE store = 'BL1'").get().d === null, `[${p.t}] and nothing is saved yet`);
  await look(p, '#tk-settings', 'days being picked'); await shot(p, 'sale-days');
  await tap(p, S + '[data-act="save-settings"]');
  eq(p.posts.at(-1).body.saleDays, ['tue', 'sat'], `[${p.t}] Save sends them`);
  eq(await text(p, S + '.tk-setmsg'), "Saved. Coliseum's sale days: every Tuesday and Saturday.", `[${p.t}] and says so`);
  const next = await rows(p, '#tk-fridays tbody tr[data-key]');
  eq(next.slice(0, 4), ['Sat Dec 26', 'Tue Dec 29', 'Fri Jan 1Kept: 3 spots reserved', 'Sat Jan 2'], `[${p.t}] the list is those days, with the kept one marked`);
  check(/^Every Tuesday and Saturday\. 50 spots each sale day/.test(await text(p, '#tk-fridays .tk-status')) && !(await p.$('#tk-fridays [data-act="to-bins"]')) && await p.$(`${sale('2026-12-26')} [data-act="day"]`), `[${p.t}] one day's sale can move by itself now`);
  await look(p, '#tk-fridays', 'picked days');
  // None picked, then back to the bins.
  await tap(p, S + '[data-day="tue"]'); await tap(p, S + '[data-day="sat"]');
  const n = p.posts.length; await tap(p, S + '[data-act="save-settings"]');
  check(p.posts.length === n && (await text(p, S + '.tk-setmsg')) === 'Pick at least one sale day.' && (await text(p, '#tk-sum')) === 'No sale days picked.', `[${p.t}] no day at all is refused on the page`);
  await p.click(S + 'label:has(#tk-follow-true)'); await settle(p); await tap(p, S + '[data-act="save-settings"]');
  eq([p.posts.at(-1).body.saleDays, await text(p, S + '.tk-setmsg')], [null, "Saved. Coliseum's ticket sales follow the bin start day."], `[${p.t}] and back to the bin start`);
});

// ── 3. From a sale to the week's bins ──
section('3 move the bin start', async o => {
  const p = await o('bin-tickets');
  await tap(p, `${sale('2026-12-25')} [data-act="to-bins"]`); await p.waitForSelector('#sst-to'); await settle(p);
  eq(await p.evaluate(() => [document.getElementById('sst-store').value, document.activeElement.id, document.querySelector('#sst-to').closest('tr').dataset.usual]), ['BL1', 'sst-to', '2026-12-25'], '"Move the bin start" opens Store Settings on that store and week, ready to pick');
  await p.evaluate(() => window.navigateToPage('bin-tickets')); await p.waitForSelector('#tk-settings [data-act="bins-page"]'); await tap(p, '#tk-settings [data-act="bins-page"]'); await p.waitForSelector('#sst-weeks tbody tr'); await settle(p);
  check(!(await p.$('#sst-to')), 'and "Change the bin start day" opens it with no week open');
});
section('3b manager', async o => {
  const p = await o('bin-tickets', { as: MANAGER });
  check(!(await p.$('#tk-fridays [data-act="to-bins"]')) && !(await p.$('#tk-fridays [data-act="day"]')), '🛑 a manager gets no button that would be refused');
  check(/To move a sale to another day, ask an admin to move the bin start\./.test(await text(p, '#tk-fridays .tk-status')), 'and is told who can');
  const q = await o('bin-tickets', { as: MANAGER, env: fresh({ saleDays: ['fri'] }) });
  check(await q.$(`${sale('2026-12-25')} [data-act="day"]`) && !/ask an admin/.test(await text(q, '#tk-fridays .tk-status')), 'on picked days they still can');
});

// ── 4. Every store on the website ──
section('4 every store', async o => {
  const env = fresh(); reserveOn(env.db, 'BL4', '2026-12-25', 2);
  const p = await o('store-settings', { env }), moved = () => env.db.prepare("SELECT store, bin_schedule_json AS j FROM store_settings WHERE bin_schedule_json LIKE '%2026-12-26%' ORDER BY store").all().map(r => r.store);
  await tap(p, `${wk('2026-12-25')} [data-act="week-edit"]`); await p.selectOption('#sst-to', '2026-12-26'); await p.check('#sst-to-all'); await tap(p, '#sst-weeks [data-act="week-save"]');
  await p.waitForFunction(() => /New bins moved/.test(document.querySelector('#sst-weeks .sst-msgrow')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});   // the stores save one after another
  eq(await under(p, wk('2026-12-25')), 'New bins moved from Fri Dec 25 to Sat Dec 26. The ticket sale moved too. Not moved: Dupont.', '🛑 the store with reservations is named, not skipped quietly');
  eq(moved(), ['BL1', 'BL14', 'BL16'], 'the others moved');
  check(!env.db.prepare("SELECT 1 FROM store_settings WHERE store = 'BL2'").get(), '🛑 a store that is not on the website gets no settings made for it');
  await p.selectOption('#sst-store', 'BL4'); await settle(p); await settle(p);
  check(/Can't move: 2 tickets reserved/.test(await text(p, wk('2026-12-25'))), 'and its own page says why');
  await p.selectOption('#sst-store', 'BL1'); await settle(p); await settle(p);
  await tap(p, '#sst-bins [data-bday="sun"]'); await p.check('#sst-first-all'); await tap(p, '#sst-bins [data-act="save-bins"]'); await settle(p); await settle(p);
  const said = await text(p, '#sst-bins .sst-binmsg'), day = env.db.prepare('SELECT store, bin_schedule_json AS j FROM store_settings ORDER BY store').all().map(r => `${r.store}:${(JSON.parse(r.j || '{}').day) || 'fri'}`);
  check(/^Saved\. New bins start every Sunday from Sun Jan \d+/.test(said), `a start day at every store (${said})`);
  eq(day.filter(x => /:sun$/.test(x)).length + (said.match(/Not changed: ([^.]*)/)?.[1].split(', ').length || 0), 4, `each of the four is changed or named (${day.join(' ')})`);
});

// ── 5. Saving, refusals and half-typed work ──
section('5 prices', async o => {
  const p = await o('store-settings'), B = '#sst-bins ', msg = () => text(p, B + '.sst-binmsg');
  await tap(p, B + '[data-act="save-bins"]');
  check((await msg()) === 'Nothing has changed.' && !p.posts.length, 'saving unchanged sends nothing');
  const set = (t, k, v) => p.fill(`${B}input[data-tier="${t}"][data-k="${k}"]`, v), saveIt = () => tap(p, B + '[data-act="save-bins"]');
  await set('1:0', 'price', 'six'); await saveIt(); eq(await msg(), 'Saturday: a bin price is a number, like 12 or 0.50.', 'a price that is not a number');
  await set('1:0', 'price', '7'); await tap(p, B + '[data-act="add-tier"][data-day="1"]');
  eq(await p.evaluate(() => [document.activeElement.dataset.tier, document.activeElement.dataset.k]), ['1:1', 'price'], 'a new price change has the focus');
  await set('1:1', 'price', '5'); await set('1:1', 'from', '00:00'); await saveIt(); eq(await msg(), 'Saturday: put the price changes in time order.', 'price changes out of order');
  check(!p.posts.length, '🛑 none of those reached the server');
  await set('1:1', 'from', '15:00'); await saveIt();
  eq(p.posts.map(x => x.body), [{ store: 'BL1', expectedRevision: 1, binPrices: { ...PRICES, sat: [{ from: '00:00', price: 7 }, { from: '15:00', price: 5 }] } }], '🛑 prices go by weekday, every other day as it was, no start day');
  eq(await msg(), 'Saved. The new prices are in.', 'and it says so');
  eq(await tiles(p, '2027-01-01').then(t => t[1]), 'Sat 2 $7 / $5', 'the weeks show them at once');
});
section('5b both panels at once', async o => {
  const p = await o('store-settings');
  await p.fill('#bp-settings [data-path="profile.phone"]', '(260) 555-0199');
  await p.fill('#sst-bins input[data-tier="1:0"][data-k="price"]', '7');
  await tap(p, `${wk('2026-12-25')} [data-act="week-edit"]`); await p.selectOption('#sst-to', '2026-12-26'); await tap(p, '#sst-weeks [data-act="week-save"]');
  const typed = () => p.evaluate(() => [document.querySelector('#bp-settings [data-path="profile.phone"]').value, document.querySelector('#sst-bins input[data-tier="1:0"][data-k="price"]').value]);
  eq(await typed(), ['(260) 555-0199', '7'], '🛑 moving a week keeps what is typed in both panels below');
  await tap(p, '#bp-settings [data-act="save-settings"]');
  eq([(await typed())[1], await text(p, '#bp-settings .bp-setmsg')], ['7', 'Saved.'], '🛑 saving the page settings keeps the half-typed price');
  await tap(p, '#sst-bins [data-act="save-bins"]');
  eq(await text(p, '#sst-bins .sst-binmsg'), 'Saved. The new prices are in.', 'which then saves, on the revision the other panel left');
  await p.fill('#bp-settings [data-path="profile.phone"]', '(260) 555-0100');
  await p.fill('#sst-bins input[data-tier="1:0"][data-k="price"]', '8'); await tap(p, '#sst-bins [data-act="save-bins"]');
  eq((await typed())[0], '(260) 555-0100', '🛑 and saving the prices keeps a half-typed phone number');
});
section('5c someone else first', async o => {
  const p = await o('store-settings');
  await tap(p, '#sst-bins [data-bday="mon"]');
  p.db.prepare("UPDATE store_settings SET revision = 9 WHERE store = 'BL1'").run();
  await tap(p, '#sst-bins [data-act="save-bins"]'); await settle(p);
  check(/The latest is shown now; your changes here were not kept\./.test(await text(p, '#sst-bins .sst-binmsg')) && await p.$eval('#sst-bins [data-bday="fri"]', x => x.getAttribute('aria-pressed')) === 'true', `🛑 a change saved under this one: the reason, and the latest (${await text(p, '#sst-bins .sst-binmsg')})`);
  await tap(p, `${wk('2026-12-25')} [data-act="week-edit"]`); await p.selectOption('#sst-to', '2026-12-26');
  reserveOn(p.db, 'BL1', '2026-12-25', 2);
  await tap(p, '#sst-weeks [data-act="week-save"]'); await settle(p);
  check(/reserved/.test(await under(p, wk('2026-12-25'))) && /Can't move: 2 tickets reserved/.test(await text(p, wk('2026-12-25'))), `🛑 a ticket reserved meanwhile: refused, and the week shows why (${await under(p, wk('2026-12-25'))})`);
});
// (Independent review, 2026-12-24.)
section('5e a start day half-picked', async o => {
  const p = await o('store-settings'), B = '#sst-bins ', price = `${B}input[data-tier="0:0"][data-k="price"]`;
  const picked = () => p.evaluate(([b, q]) => [document.querySelector(b + '[data-bday="sun"]').getAttribute('aria-pressed'), document.querySelector(q).value], [B, price]);
  const first = () => p.$eval('#sst-first', x => [x.value, [...x.options].map(q => q.value)]);
  await tap(p, B + '[data-bday="sun"]');
  const [f0, offered] = await first();
  check(!/right away/.test(await text(p, B)), 'a new start day alone says nothing about new prices');
  await p.fill(price, '15');
  check(/The prices you changed start right away, this week too\./.test(await text(p, B)), '🛑 with new prices, it says those start this week');
  await look(p, '#sst-bins', 'a start day and prices being picked');
  await p.fill('#bp-settings [data-path="profile.phone"]', '(260) 555-0199'); await tap(p, '#bp-settings [data-act="save-settings"]'); await settle(p);
  eq([await picked(), (await first())[0]], [['true', '15'], f0], '🛑 saving the page settings keeps the day, its first date and the price');
  // Someone reserves a Jan 1 ticket: the first date picked is no longer one this store can start on. (No settings changed.)
  const gone = offered.find(d => d < '2027-01-08'); check(gone, `a first date in the week of January 1 is offered (${offered})`);
  await p.selectOption('#sst-first', gone); reserveOn(p.db, 'BL1', '2027-01-01', 2);
  await tap(p, B + '[data-act="save-bins"]'); await settle(p);
  const said = await text(p, B + '.sst-binmsg'), [f1, now] = await first();
  eq([p.last === 200, /not kept/.test(said), await picked()], [false, false, ['true', '15']], `🛑 a refusal that changed nothing keeps what is typed (${said})`);
  check(!now.includes(gone) && now.includes(f1), `and the first date is one that is still offered (${f1})`);
  check(/^After you save, new bins start:.* Sun Jan/.test(await text(p, '#sst-after')), `with what it would do (${await text(p, '#sst-after')})`);
  await tap(p, B + '[data-act="save-bins"]'); await settle(p);
  check(/^Saved\. New bins start every Sunday from /.test(await text(p, B + '.sst-binmsg')), 'saving again works');
  check(/New bins every Sunday, from Sun Jan \d+\./.test(await text(p, '#sst-weeks')), `🛑 a start day still to come says from when (${(await text(p, '#sst-weeks'))?.slice(0, 90)})`);
});
section('5d double click, other store', async o => {
  const p = await o('store-settings'); let go; p.hold = new Promise(r => { go = r; });
  await p.click('#sst-bins [data-bday="sun"]');
  await p.evaluate(() => { const x = document.querySelector('#sst-bins [data-act="save-bins"]'); x.click(); x.click(); document.querySelector('#sst-bins [data-act="save-bins"]').click(); });
  go(); p.hold = null; await settle(p); await settle(p);
  eq(p.posts.length, 1, '🛑 a double click saves once');
});

// ── 6. Store Preview's date ──
section('6 new preview', async o => {
  const env = fresh(); env.db.prepare("UPDATE store_settings SET bin_schedule_json = ? WHERE store = 'BL1'").run(JSON.stringify({ day: 'fri', from: null, before: null, moves: { '2026-12-25': '2026-12-26' } }));
  const p = await o('bin-preview', { env }); await p.selectOption('#bp-store', 'BL1'); await settle(p); await settle(p);
  await tap(p, '#bp-list [data-act="new"]');
  eq(await p.$eval('#bp-detail input[type="date"]', x => x.value), '2026-12-26', 'a new bins preview is for the next bin start, moved week and all');
});

// Four at a time: each has its own database and browser context.
const queue = [...jobs]; await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) await queue.shift()(); }));
await b.close(); srv.close();
const bad = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  ✗  '} ${m}`);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
