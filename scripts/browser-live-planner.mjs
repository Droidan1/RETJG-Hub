// Live Sales › Show Planner (migration-110), in a REAL BROWSER against the REAL worker.
//
// 🛑 NOT PART OF `scripts/test.sh` (needs playwright-core and a Chromium). Run by hand after any change to
// the planner page, its worker actions or the Live Sales nav:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-live-planner.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// The page's live-plan* requests are answered by worker.js itself over an in-memory D1 (the harness's), so
// every save below is checked in the database, not in the DOM alone. Dates are relative to today (Eastern).
//
// WHAT IT PINS
//   1. Admins: the sidebar item and the phone tab (Planner where Money was) open the page; the week board
//      draws plans, the Whatnot show a plan became (three ticks), a show only Whatnot has ("From Whatnot"),
//      Needs attention (no host, overlap, open day) and both locations.
//   2. Editing: hosts (several), items pulled, a new show from price + theme, adopting a Whatnot-only show,
//      Copy last week, a day off and the planner settings — each written to D1.
//   3. Readers (an executive in Live Sales): no Add, Copy or Settings, and a show opens read-only.
//   4. Month view, the phone layout (day strip, day list, bottom sheet), an old worker and a database
//      without migration-110 each say something sensible.
//   5. Every text node clears 4.5:1 against its composited background in light, dark and pure black, at
//      desktop and phone width, in every state (board, month, edit sheet, done sheet, dialogs); nothing is
//      under 11px or heavier than 600 except the page title.
// The figures and names are made up: this repo is public.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:  npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is missing or empty. Run `bash scripts/build.sh` first.\n');
  process.exit(2);
}
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(8099, r));
const ORIGIN = 'http://127.0.0.1:8099';

const results = [];
const check = (c, m) => results.push([!!c, m]);
const eq = (got, want, m) => { const same = JSON.stringify(got) === JSON.stringify(want); check(same, `${m}${same ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`); };

// ── the real worker over an in-memory D1 ──────────────────────────────────────
const H = await import('./lib/worker-harness.mjs');
const WORKER = await H.loadWorker(repo);
H.blockNetwork();
const sql = (m) => fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8');
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
const TODAY = ET.format(new Date());
const add = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
const weekStart = (d) => add(d, -dow(d));
// Eastern wall time → ISO instant (EST/EDT by asking Intl what UTC offset that day has).
const isoAt = (date, min) => {
  const guess = Date.parse(`${date}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00Z`);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(guess)).map(x => [x.type, x.value]));
  const shown = (+p.hour % 24) * 60 + +p.minute;
  let off = shown - min; if (off > 720) off -= 1440; if (off < -720) off += 1440;
  return new Date(guess - off * 60e3).toISOString();
};
// Planned days are the next two days in THIS week where possible, so the week board on load shows them.
const D1_ = add(TODAY, 1);
const D2_ = add(TODAY, 2);
const sameWeek = (d) => weekStart(d) === weekStart(TODAY);

function freshDb({ m110 = true, m111 = true } = {}) {
  const { db, env } = H.makeEnv(repo);
  for (const m of ['015', '031', '033', '084', '085', '086']) db.exec(sql(m));
  H.applyMigrationAlters(db, repo);
  if (m110) db.exec(sql('110'));
  if (m110 && m111) {
    db.exec(sql('111'));
    // This week's Coliseum budget, so the Budget tile and the lane line have something to say.
    db.prepare("INSERT INTO live_plan_budgets (period, period_start, store, amount, updated_by, updated_at) VALUES ('week', ?, 'BL1', 9000, 'seed', ?)").run(weekStart(TODAY), new Date().toISOString());
  }
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  db.prepare('INSERT OR REPLACE INTO user_grants (user_id,business_id,role,units) VALUES (?,?,?,?)').run('u-exec', 'live', 'executive', null);
  env.WHATNOT_API_TOKEN = 'wn_main';
  const sh = db.prepare('INSERT INTO whatnot_shows (id,title,status,scheduled_start_at,started_at,show_date,store,synced_at,account) VALUES (?,?,?,?,?,?,?,?,?)');
  const an = db.prepare('INSERT INTO whatnot_show_analytics (show_id,calculation_status,sales,buyers,stream_minutes,fetched_at) VALUES (?,?,?,?,?,?)');
  // The last 8 days: four shows a day, ended, with figures.
  const TITLES = [[510, '$5 Starts : Bag Deals', 900], [660, '$1 Starts : Womens Fashion Finds', 500], [840, '$2 Starts : Christmas Apparel Finds', 600], [1020, '$5 Starts : Coat Finds', 1400]];
  for (let i = 1; i <= 8; i++) {
    const day = add(TODAY, -i);
    TITLES.forEach(([min, title, base], k) => {
      const id = `ended-${i}-${k}`;
      sh.run(id, title, 'ended', isoAt(day, min), isoAt(day, min), day, min < 930 ? 'BL1' : 'BL14', 'x', null);
      an.run(id, 'CALCULATED', base + i * 10, 20 + k, 150, 'x');
    });
  }
  // Ahead: the 2 PM show on D1 is in Whatnot (2:05 PM) and planned; a 5 PM show on D1 is in Whatnot only.
  sh.run('wn-d1-205', '$2 Starts : Christmas Apparel Finds', 'scheduled', isoAt(D1_, 845), null, D1_, 'BL1', 'x', null);
  sh.run('wn-d1-500', '$5 Starts : Coat Finds', 'scheduled', isoAt(D1_, 1020), null, D1_, 'BL14', 'x', null);
  const at = new Date().toISOString();
  const pl = !m110 ? null : db.prepare(`INSERT INTO live_show_plans (id, show_date, start_min, mins, store, account, title, price, theme, hosts, goal, goal_source, pulled,
    item_count, notes, whatnot_id, revision, created_by, created_at, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'manual', ?, ?, ?, NULL, 1, 'seed', ?, 'seed', ?)`);
  if (m110) {
    pl.run('p-ready', D1_, 840, 150, 'BL1', 'main', '$2 Starts : Christmas Apparel Finds', 2, 'Christmas Apparel Finds', '["Riley","Casey"]', 650, 1, 160, 'Pallet 14.', at, at);
    pl.run('p-nohost', D1_, 510, 150, 'BL1', 'main', '$5 Starts : Bag Deals', 5, 'Bag Deals', '[]', 950, 0, null, null, at, at);
    pl.run('p-over-a', D2_, 660, 180, 'BL1', 'main', '$1 Starts : Womens Fashion Finds', 1, 'Womens Fashion Finds', '["Jordan"]', 550, 0, null, null, at, at);
    pl.run('p-over-b', D2_, 720, 90, 'BL1', 'main', '$1 Starts : Jewelry Finds', 1, 'Jewelry Finds', '["Sam"]', null, 0, null, null, at, at);
    // Last week, for Copy last week: two shows on days that are still ahead this week.
    for (const [id, off, min, title] of [['p-last-1', 1, 600, '$3 Starts : Kids Apparel Finds'], ['p-last-2', 2, 1080, '$10 Starts : Coat Finds']]) {
      const day = add(weekStart(TODAY), -7 + dow(TODAY) + off);
      pl.run(id, day, min, 120, min < 930 ? 'BL1' : 'BL14', 'main', title, null, null, '["Morgan"]', 700, 0, null, null, at, at);
    }
    db.prepare("INSERT INTO live_plan_settings (key, value, updated_by, updated_at) VALUES ('hosts', ?, 'seed', ?)").run(JSON.stringify(['Jordan', 'Casey', 'Riley', 'Morgan', 'Sam']), at);
  }
  return { db, env, old: false };
}
let W = freshDb();
const UID = { superuser: 'u-su', executive: 'u-exec' };

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open({ role = 'superuser', theme = 'dark', phone = false } = {}) {
  const ctx = await b.newContext(Object.assign({ timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' },
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1400, height: 950 } }));
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errs.push('console: ' + m.text()); });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN }).catch(() => {});
  await page.route(u => !u.href.startsWith(ORIGIN) && !(u.hostname === 'api.retjghub.com' && /^live-plan/.test(u.searchParams.get('action') || '')), r => r.abort());
  await page.route(u => u.hostname === 'api.retjghub.com' && /^live-plan/.test(u.searchParams.get('action') || ''), async route => {
    const q = route.request();
    const cors = { 'content-type': 'application/json', 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' };
    try {
      if (W.old) return await route.fulfill({ status: 403, headers: cors, body: JSON.stringify({ error: 'Forbidden', code: 'UNCLASSIFIED_ACTION' }) });
      const res = await WORKER.fetch(new Request(q.url(), { method: q.method(), body: q.method() === 'POST' ? q.postData() : undefined,
        headers: { 'Content-Type': 'application/json', Cookie: `session=sess-${UID[role]}` } }), W.env, H.ctx);
      await route.fulfill({ status: res.status, headers: cors, body: await res.text() });
    } catch (e) { /* the page went away */ }
  });
  await page.addInitScript(({ theme, role }) => {
    try {
      localStorage.setItem('darkMode', String(theme !== 'light'));
      localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
      sessionStorage.setItem('retjg.activeBusiness', 'live');
      localStorage.setItem('bioPromptDismissed', '1');
    } catch (e) {}
    const real = window.fetch;
    window.fetch = async (u, o) => {
      const s = String(u && u.url ? u.url : u);
      const J = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
      if (!s.startsWith('https://')) return real(u, o);
      const action = new URL(s).searchParams.get('action') || '';
      if (action.startsWith('live-plan')) return real(u, o);
      if (action === 'auth-me') return J({ authenticated: true, email: 'dana.ruiz@example.com', name: 'Dana Ruiz', role, pages: {},
        businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true },
          { id: 'live', name: 'Live Sales', unitNoun: 'store', unitCount: 4, connected: true }] });
      return J({ ok: true });
    };
  }, { theme, role });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.getElementById('app')?.classList.contains('hidden'), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  return { ctx, page, errs };
}
const go = async (page) => {
  await page.evaluate(() => navigateToPage('live-planner'));
  await page.waitForFunction(() => document.querySelector('#pln-body .pln-tiles, #pln-body .pln-msg:not(:empty)') && !/Loading/.test(document.getElementById('pln-body').textContent), null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(100);
};
const toWeekOf = async (page, d) => { if (!sameWeek(d)) { await page.evaluate(() => plnStep(1)); await page.waitForTimeout(400); } };
const sheetOpen = (page) => page.waitForFunction(() => !!document.querySelector('#pln-sheet-root .pln-sheet, #pln-sheet-root .pln-dlg'), null, { timeout: 5000 });
const sheetGone = (page) => page.waitForFunction(() => !document.querySelector('#pln-sheet-root .pln-sheet, #pln-sheet-root .pln-dlg'), null, { timeout: 6000 });
const row = (id) => W.db.prepare('SELECT * FROM live_show_plans WHERE id = ?').get(id);
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped after "${(results[results.length - 1] || [])[1]}" — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}

// Contrast + type audit of whatever is on screen inside `sel`s.
const AUDIT = (sels) => {
  const parse = c => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (t, bg) => ({ r: t.r * t.a + bg.r * (1 - t.a), g: t.g * t.a + bg.g * (1 - t.a), b: t.b * t.a + bg.b * (1 - t.a), a: 1 });
  const lum = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, c) => { const x = lum(a), y = lum(c); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  // The backdrop of a fixed sheet is the scrim over the page; measured on the sheet's own background chain.
  const bgOf = (el) => { const ch = []; for (let n = el; n && n.nodeType === 1; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0) ch.push(c); if (c && c.a === 1) break; }
    let bg = parse(getComputedStyle(document.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 }; if (bg.a < 1) bg = over(bg, { r: 255, g: 255, b: 255, a: 1 });
    for (let i = ch.length - 1; i >= 0; i--) bg = over(ch[i], bg); return bg; };
  let min = 99, n = 0; const fails = [], small = [], heavy = [];
  for (const sel of sels) for (const rootEl of document.querySelectorAll(sel)) rootEl.querySelectorAll('*').forEach(el => {
    const txt = [...el.childNodes].filter(x => x.nodeType === 3 && x.textContent.trim()).map(x => x.textContent.trim()).join(' ');
    if (!txt || el.closest('svg') || el.closest('option')) return;
    const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) return;
    const r0 = el.getBoundingClientRect(); if (r0.width === 0 || r0.height === 0) return;
    let faded = false; for (let e = el; e; e = e.parentElement) if (+getComputedStyle(e).opacity < 1) faded = true;
    if (faded || el.closest(':disabled')) return;
    const fg = parse(cs.color); if (!fg) return;
    const bg = bgOf(el), r = ratio(over(fg, bg), bg); n++;
    if (r < min) min = r; if (r < 4.5) fails.push(`"${txt.slice(0, 26)}" ${r.toFixed(2)}`);
    if (parseFloat(cs.fontSize) < 11) small.push(`"${txt.slice(0, 20)}" ${cs.fontSize}`);
    if (+cs.fontWeight > 600 && !el.matches('h1')) heavy.push(`"${txt.slice(0, 20)}" ${cs.fontWeight}`);
  });
  return { min: +min.toFixed(2), n, fails: fails.slice(0, 6), small: small.slice(0, 6), heavy: heavy.slice(0, 6) };
};
const audit = async (page, label, sels = ['#page-live-planner', '#pln-sheet-root']) => {
  const a = await page.evaluate(AUDIT, sels);
  check(a.n > 0 && !a.fails.length, `${label}: every text node ≥ 4.5:1 (${a.n} measured, lowest ${a.min})${a.fails.length ? ' — ' + a.fails.join(', ') : ''}`);
  check(!a.small.length, `${label}: nothing under 11px${a.small.length ? ' — ' + a.small.join(', ') : ''}`);
  check(!a.heavy.length, `${label}: nothing heavier than 600${a.heavy.length ? ' — ' + a.heavy.join(', ') : ''}`);
  return a.min;
};

// ── 1. An admin's week board ──────────────────────────────────────────────────
await section('1. week board', async () => {
  const { page, errs } = await open();
  const side = await page.evaluate(() => [...document.querySelectorAll('[data-menu-section="Live Sales"]')].filter(n => !n.classList.contains('hidden')).map(n => n.querySelector('.nav-label').textContent.trim()));
  check(side.indexOf('Show Planner') === side.indexOf('Show Calendar') + 1, `the sidebar lists Show Planner after Show Calendar (${side.join(' / ')})`);
  await page.click('#nav-live-planner');
  await page.waitForFunction(() => !!document.querySelector('#pln-body .pln-tiles'), null, { timeout: 8000 });
  check(await page.evaluate(() => !document.getElementById('page-live-planner').classList.contains('hidden')), 'the sidebar item opens the page');
  await toWeekOf(page, D1_);
  const lanes = await page.$$eval('#pln-body .pln-lane .nm', ns => ns.map(n => n.textContent.trim()));
  eq(lanes.length, 2, 'two lanes: one per Whatnot location');
  const ready = await page.$eval('[data-pln-open="p:p-ready"]', n => ({ ok: n.querySelectorAll('.pln-rd i.ok').length, no: n.querySelectorAll('.pln-rd i.no').length, txt: n.textContent }));
  eq([ready.ok, ready.no], [3, 0], 'the 2 PM plan Whatnot has (2:05 PM) shows host, pulled and in Whatnot ticked');
  check(/Riley, Casey/.test(ready.txt), 'both hosts are on the card');
  check(await page.$('[data-pln-open="w:wn-d1-500"]') !== null, 'the 5 PM show only Whatnot has is drawn');
  const wnTxt = await page.$eval('.pln-pc[data-pln-open="w:wn-d1-500"]', n => n.textContent.replace(/\s+/g, ' ').trim());
  check(/From Whatnot/.test(wnTxt), `…marked From Whatnot (${wnTxt})`);
  check(await page.$('[data-pln-open="w:wn-d1-205"]') === null, 'the matched Whatnot show is not drawn twice');
  const att = await page.$$eval('#pln-body .pln-attn button', ns => ns.map(n => n.textContent.replace(/\s+/g, ' ').trim()));
  check(att.some(t => /No host/.test(t)), `Needs attention lists the show with no host (${att.length} rows)`);
  check(att.some(t => /Overlaps/.test(t)), 'Needs attention lists the overlapping shows');
  check(att.some(t => /5:00 PM.*Not planned/.test(t)), 'Needs attention lists the Whatnot-only show as not planned');
  check(await page.$eval('#pln-body .pln-tile.att .v', n => +n.textContent > 0), 'the Needs attention tile counts them');
  const acts = await page.evaluate(() => ({ add: !document.getElementById('pln-edit-acts').classList.contains('hidden'), set: !document.getElementById('pln-settings').classList.contains('hidden') }));
  eq(acts, { add: true, set: true }, 'an admin gets Add, Copy and Settings');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 2. Editing, each write checked in D1 ──────────────────────────────────────
await section('2. editing', async () => {
  W = freshDb();
  const { page, errs } = await open({ theme: 'light' });
  await go(page); await toWeekOf(page, D1_);
  // Hosts and prep on the show with no host.
  await page.click('[data-pln-open="p:p-nohost"]'); await sheetOpen(page);
  await page.click('#pln-f-hosts [data-host="Casey"]');
  await page.click('#pln-f-hosts [data-host="Jordan"]');
  await page.check('#pln-f-pulled');
  await page.fill('#pln-f-items', '120');
  await page.click('[data-pln-save]'); await sheetGone(page);
  const r1 = row('p-nohost');
  eq([JSON.parse(r1.hosts), r1.pulled, r1.item_count, r1.revision], [['Casey', 'Jordan'], 1, 120, 2], 'two hosts, pulled and 120 items saved; revision 2');
  // A new show from price + theme.
  await page.click('#pln-edit-acts .pln-btn.go'); await sheetOpen(page);
  await page.fill('#pln-f-date', D2_); await page.dispatchEvent('#pln-f-date', 'change');
  await page.fill('#pln-f-start', '17:30'); await page.dispatchEvent('#pln-f-start', 'change');
  await page.click('#pln-f-price [data-price="10"]');
  await page.selectOption('#pln-f-theme', 'Coat Finds');
  const title = await page.inputValue('#pln-f-title');
  eq(title, '$10 Starts : Coat Finds', 'price + theme build the Whatnot title');
  check(/Battle Creek|BL14/.test(await page.$eval('.pln-files', n => n.textContent)), '5:30 PM files to BL14');
  await page.click('[data-pln-save]'); await sheetGone(page);
  const nw = W.db.prepare("SELECT * FROM live_show_plans WHERE title = '$10 Starts : Coat Finds' AND show_date = ?").get(D2_);
  check(nw && nw.store === 'BL14' && nw.start_min === 1050 && nw.price === 10 && nw.theme === 'Coat Finds', `the new show is in D1 at 5:30 PM, BL14 (${nw && nw.store})`);
  // Adopt the Whatnot-only show.
  await page.click('[data-pln-open="w:wn-d1-500"]'); await sheetOpen(page);
  check(/From Whatnot/.test(await page.$eval('#pln-sheet-root .pln-chip', n => n.textContent)), 'a Whatnot-only show opens as From Whatnot');
  check(/Scheduled in Whatnot/.test(await page.$eval('#pln-sheet-root .pln-wn', n => n.textContent)), '…already scheduled in Whatnot');
  await page.click('#pln-f-hosts [data-host="Morgan"]');
  await page.click('[data-pln-save]'); await sheetGone(page);
  const ad = W.db.prepare("SELECT * FROM live_show_plans WHERE whatnot_id = 'wn-d1-500'").get();
  check(ad && JSON.parse(ad.hosts)[0] === 'Morgan', 'Add to the planner saves a plan pinned to that Whatnot show');
  check(await page.$('[data-pln-open="w:wn-d1-500"]') === null, '…and the board now draws it as a plan');
  // Not in Whatnot: the button copies the title and opens Whatnot; nothing is sent.
  await page.click('[data-pln-open="p:p-over-b"]'); await sheetOpen(page);
  const [popup] = await Promise.all([page.waitForEvent('popup', { timeout: 4000 }).catch(() => null), page.click('[data-pln-create]')]);
  check(popup && /whatnot\.com\/dashboard\/lives/.test(popup.url()), `Copy title and open Whatnot opens the seller dashboard (${popup && popup.url()})`);
  const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
  if (clip != null) eq(clip, '$1 Starts : Jewelry Finds', '…with the title on the clipboard');
  await page.click('#pln-sheet-root [data-pln-close]'); await sheetGone(page);
  // Day off on an open day, if this week has one ahead; then undo.
  const off = await page.$('[data-pln-dayoff]');
  if (off) {
    const [day, store] = (await off.getAttribute('data-pln-dayoff')).split('|');
    await off.click();
    await page.waitForFunction(([d, s]) => !!document.querySelector(`[data-pln-dayon="${d}|${s}"]`), [day, store], { timeout: 5000 });
    check(!!W.db.prepare('SELECT 1 FROM live_plan_days_off WHERE show_date = ? AND store = ?').get(day, store), 'Day off is written');
    await page.click(`[data-pln-dayon="${day}|${store}"]`);
    await page.waitForFunction(([d, s]) => !document.querySelector(`[data-pln-dayon="${d}|${s}"]`), [day, store], { timeout: 5000 });
    check(!W.db.prepare('SELECT 1 FROM live_plan_days_off WHERE show_date = ? AND store = ?').get(day, store), '…and Undo removes it');
  }
  // Settings: a host added, Saturday on for Coliseum.
  await page.click('#pln-settings'); await sheetOpen(page);
  await page.fill('#pln-s-hosts', 'Jordan\nCasey\nRiley\nMorgan\nSam\nTaylor');
  const satWas = await page.getAttribute('[data-usual="BL1"] [data-dow="6"]', 'aria-pressed');
  await page.click('[data-usual="BL1"] [data-dow="6"]');
  await page.click('[data-pln-setsave]'); await sheetGone(page);
  const set = Object.fromEntries(W.db.prepare('SELECT key, value FROM live_plan_settings').all().map(r => [r.key, JSON.parse(r.value)]));
  check(set.hosts.includes('Taylor'), 'the host list gains Taylor');
  eq(set.usual_days.BL1.includes(6), satWas !== 'true', 'Saturday toggled for Coliseum');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 3. Copy last week ─────────────────────────────────────────────────────────
await section('3. copy last week', async () => {
  W = freshDb();
  const { page, errs } = await open();
  await go(page);
  const before = W.db.prepare('SELECT COUNT(*) AS n FROM live_show_plans').get().n;
  await page.click('#pln-copy'); await sheetOpen(page);
  await page.waitForFunction(() => /Adds|Nothing to add/.test(document.querySelector('#pln-sheet-root .pln-dlg')?.textContent || ''), null, { timeout: 5000 });
  const txt = await page.$eval('#pln-sheet-root .pln-dlg', n => n.textContent.replace(/\s+/g, ' '));
  check(/Nothing is sent to Whatnot/.test(txt), 'the dialog says nothing is sent to Whatnot');
  eq(W.db.prepare('SELECT COUNT(*) AS n FROM live_show_plans').get().n, before, 'opening the dialog writes nothing (a dry run)');
  const go_ = await page.$('[data-pln-copygo]');
  check(!!go_ && /Adds 2/.test(txt), `last week's two shows still ahead are offered (${txt.slice(0, 90)})`);
  if (go_) {
    await go_.click(); await sheetGone(page);
    eq(W.db.prepare('SELECT COUNT(*) AS n FROM live_show_plans').get().n, before + 2, 'Add writes the two copies');
  }
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 4. A reader ───────────────────────────────────────────────────────────────
await section('4. reader', async () => {
  W = freshDb();
  const { page, errs } = await open({ role: 'executive' });
  await go(page); await toWeekOf(page, D1_);
  const acts = await page.evaluate(() => ({ add: !document.getElementById('pln-edit-acts').classList.contains('hidden'), set: !document.getElementById('pln-settings').classList.contains('hidden'),
    adds: document.querySelectorAll('#pln-body [data-pln-addday], #pln-body [data-pln-dayoff], #pln-body [data-pln-check]').length }));
  eq(acts, { add: false, set: false, adds: 0 }, 'a reader gets no Add, Copy, Settings, day-off or Check links');
  await page.click('[data-pln-open="p:p-ready"]'); await sheetOpen(page);
  const sh = await page.evaluate(() => ({ save: !!document.querySelector('#pln-sheet-root [data-pln-save]'), inputs: document.querySelectorAll('#pln-sheet-root input, #pln-sheet-root select, #pln-sheet-root textarea').length, txt: document.querySelector('#pln-sheet-root .pln-dl')?.textContent || '' }));
  eq([sh.save, sh.inputs], [false, 0], 'a show opens read-only');
  check(/Riley, Casey/.test(sh.txt) && /Items pulled/.test(sh.txt), '…with its hosts and prep');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 5. Month view, phone, old worker, no migration ────────────────────────────
await section('5. month + phone', async () => {
  W = freshDb();
  const { page, errs } = await open();
  await go(page);
  await page.click('#pln-v-month');
  await page.waitForFunction(() => !!document.querySelector('#pln-body .pln-mg'), null, { timeout: 5000 });
  check(/\d{4}/.test(await page.textContent('#pln-label')), `the label names the month (${await page.textContent('#pln-label')})`);
  check((await page.$$('#pln-body .pln-mc')).length >= 30, `the month grid draws the shows (${(await page.$$('#pln-body .pln-mc')).length})`);
  check(!errs.length, `month: no page errors (${errs.slice(0, 2).join(' | ')})`);
  const ph = await open({ phone: true });
  await go(ph.page);
  const bar = await ph.page.evaluate(() => [...document.querySelectorAll('#bottom-nav .bn-tab')].filter(t => t.offsetParent).map(t => t.querySelector('.bn-lb')?.textContent.trim()));
  eq(bar, ['Overview', 'Shows', 'Calendar', 'Planner', 'Menu'], 'the phone bar: Planner where Money was');
  const lay = await ph.page.evaluate(() => ({ wk: getComputedStyle(document.querySelector('#pln-body .pln-wk')).display, strip: getComputedStyle(document.querySelector('#pln-body .pln-strip')).display,
    rows: document.querySelectorAll('#pln-body .pln-dlist .pln-row').length, fits: document.documentElement.scrollWidth <= 390 }));
  eq([lay.wk, lay.strip], ['none', 'grid'], 'phone: the day strip replaces the board');
  check(lay.fits, 'phone: nothing wider than the screen');
  await ph.page.click(`[data-pln-sel="${D1_}"]`).catch(() => {});
  if (sameWeek(D1_)) {
    await ph.page.click('#pln-body .pln-dlist [data-pln-open="p:p-ready"]'); await sheetOpen(ph.page);
    const box = await ph.page.$eval('#pln-sheet-root .pln-sheet', n => { const r = n.getBoundingClientRect(); return { bottom: Math.round(r.bottom), left: Math.round(r.left) }; });
    eq([box.left, box.bottom], [0, 844], 'phone: a show opens as a sheet from the bottom');
  }
  check(!ph.errs.length, `phone: no page errors (${ph.errs.slice(0, 2).join(' | ')})`);
  W.old = true;
  const o = await open();
  await go(o.page);
  check(/has not been updated for the Show Planner/.test(await o.page.textContent('#pln-body')), 'an old worker gets a sentence');
  W = freshDb({ m110: false });
  const n = await open();
  await go(n.page);
  check(/migration-110/.test(await n.page.textContent('#pln-body')), 'no migration-110: the page says so');
});

// ── 7. Budgets (migration-111): tile, lane line, upload, remove ───────────────────
const mdY = (d) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}/${d.slice(0, 4)}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const budgetRow = (period, start, store) => W.db.prepare('SELECT amount FROM live_plan_budgets WHERE period = ? AND period_start = ? AND store = ?').get(period, start, store);
await section('7. budgets', async () => {
  W = freshDb();
  const { page, errs } = await open({ theme: 'light' });
  await go(page);
  const tile = await page.$eval('#pln-body .pln-tile-bud', n => n.textContent.replace(/\s+/g, ' ').trim());
  check(/Budget this week/.test(tile) && /\$9,000/.test(tile), `the Budget tile shows this week's $9,000 (${tile})`);
  check(/BL14 has none/.test(tile), '…and says Battle Creek has none');
  check(/sold \+ planned/.test(tile) && /(short|over)/.test(tile), '…against sold + planned, short or over');
  const lane = await page.$$eval('#pln-body .pln-lane', ns => ns.map(n => n.textContent.replace(/\s+/g, ' ')));
  check(/Budget \$9,000/.test(lane[0]) && !/Budget/.test(lane[1]), 'the Coliseum row carries its budget; Battle Creek, with none, does not');
  eq(await page.$eval('#pln-body .pln-tiles', n => getComputedStyle(n).gridTemplateColumns.split(' ').length), 5, 'five tiles across on a desktop');
  // Upload: one line wrong, then fixed.
  await page.click('#pln-body .pln-tile-bud [data-pln-budgets]'); await sheetOpen(page);
  await page.waitForFunction(() => !/Loading/.test(document.querySelector('#pln-sheet-root .pln-dlg')?.textContent || 'Loading'), null, { timeout: 5000 });
  const next = add(weekStart(TODAY), 7);
  const good = `Week, Location, Amount\n${mdY(add(next, 3))}\tBattle Creek\t$7,000\n${mdY(TODAY)}, BL1, 9500`;
  await page.fill('#pln-b-text', good + '\nsoon, BL1, 5');
  const p1 = await page.$eval('#pln-b-prev', n => n.textContent.replace(/\s+/g, ' '));
  check(/1 line to fix/.test(p1) && /"soon" is not a date/.test(p1), `a bad line is named and stops the save (${p1.slice(0, 80)})`);
  check(await page.$eval('[data-pln-budsave]', b => b.disabled), '…Save is off');
  await page.fill('#pln-b-text', good);
  const p2 = await page.$eval('#pln-b-prev', n => n.textContent.replace(/\s+/g, ' '));
  check(/1 new · 1 changed/.test(p2) && /\$9,000 → \$9,500/.test(p2), `the preview says what each line does (${p2.slice(0, 90)})`);
  check(/Week of Sun/.test(p2), '…a date mid-week files to its Sunday');
  await page.click('[data-pln-budsave]');
  await page.waitForFunction(() => /None yet|Remove/.test(document.querySelector('#pln-sheet-root .pln-dlg')?.textContent || '') && !document.querySelector('#pln-b-prev table'), null, { timeout: 6000 });
  eq([budgetRow('week', next, 'BL14')?.amount, budgetRow('week', weekStart(TODAY), 'BL1')?.amount], [7000, 9500], 'both written to D1');
  // Monthly, by month name.
  await page.click('[data-pln-budper="month"]');
  const ym = TODAY.slice(0, 7);
  await page.fill('#pln-b-text', `${MONTHS[+ym.slice(5) - 1]} ${ym.slice(0, 4)}, Battle Creek, 40000`);
  await page.click('[data-pln-budsave]');
  await page.waitForFunction(() => !document.querySelector('#pln-b-prev table'), null, { timeout: 6000 });
  eq(budgetRow('month', ym + '-01', 'BL14')?.amount, 40000, 'a monthly budget by month name is written');
  // Remove, through the app's own confirm.
  await page.click(`[data-pln-buddel="month|${ym}-01|BL14"]`);
  await page.click('button[data-act="ok"]');
  await page.waitForFunction(() => !document.querySelector('[data-pln-buddel^="month|"]'), null, { timeout: 6000 });
  check(!budgetRow('month', ym + '-01', 'BL14'), 'Remove deletes it');
  await page.click('#pln-sheet-root button[data-pln-close]'); await sheetGone(page);
  check(/\$9,500/.test(await page.$eval('#pln-body .pln-tile-bud', n => n.textContent)), 'the tile shows the new $9,500');
  await page.click('#pln-v-month'); await page.waitForTimeout(500);
  check(/Budget this month/.test(await page.$eval('#pln-body .pln-tile-bud', n => n.textContent)), 'the month view reads the month budget (none now)');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  // A reader: the tile, no link.
  const rd = await open({ role: 'executive' });
  await go(rd.page);
  eq(await rd.page.$$eval('#pln-body [data-pln-budgets]', ns => ns.length), 0, 'a reader sees the budget but no Change link');
  // Phone: the Budget tile spans the row.
  const ph = await open({ phone: true });
  await go(ph.page);
  const sp = await ph.page.$eval('#pln-body .pln-tile-bud', n => { const r = n.getBoundingClientRect(), p = n.parentElement.getBoundingClientRect(); return Math.round(r.width) === Math.round(p.width); });
  check(sp, 'phone: the Budget tile is full width');
  // Before migration-111: four tiles, no Budgets anywhere.
  W = freshDb({ m111: false });
  const nm = await open();
  await go(nm.page);
  eq([await nm.page.$$eval('#pln-body .pln-tile', ns => ns.length), await nm.page.$$eval('#pln-body .pln-tile-bud', ns => ns.length)], [4, 0], 'before migration-111: the four tiles, no Budget tile');
  check(!nm.errs.length, `before 111: no page errors (${nm.errs.slice(0, 2).join(' | ')})`);
});

// ── 6. Contrast, type size and weight, every state ────────────────────────────
await section('6. contrast', async () => {
  W = freshDb();
  const mins = [];
  for (const theme of ['light', 'dark', 'oled']) for (const phone of [false, true]) {
    const tag = `${theme} ${phone ? 'phone' : 'desktop'}`;
    const { page } = await open({ theme, phone });
    await go(page); await toWeekOf(page, D1_);
    mins.push(await audit(page, `${tag} week`));
    await page.click(phone ? `#pln-body .pln-dlist [data-pln-open]` : '[data-pln-open="p:p-nohost"]').catch(() => {});
    if (await page.$('#pln-sheet-root .pln-sheet')) { mins.push(await audit(page, `${tag} edit sheet`, ['#pln-sheet-root'])); await page.click('#pln-sheet-root [data-pln-close]'); }
    const done = await page.$('#pln-body .pln-pc.done, #pln-body .pln-row:not(.warn)');
    await page.evaluate(() => plnSetView('month')); await page.waitForTimeout(400);
    mins.push(await audit(page, `${tag} month`));
    const chip = await page.$('#pln-body .pln-mc.done');
    if (chip && !phone) { await chip.click(); await sheetOpen(page); mins.push(await audit(page, `${tag} done sheet`, ['#pln-sheet-root'])); await page.click('#pln-sheet-root [data-pln-close]'); }
    await page.evaluate(() => plnSetView('week')); await page.waitForTimeout(300);
    await page.evaluate(() => plnOpenCopy()); await page.waitForTimeout(500);
    mins.push(await audit(page, `${tag} copy dialog`, ['#pln-sheet-root']));
    await page.evaluate(() => plnClose());
    await page.evaluate(() => plnOpenSettings()); await page.waitForTimeout(200);
    mins.push(await audit(page, `${tag} settings`, ['#pln-sheet-root']));
    await page.evaluate(() => plnClose());
    await page.evaluate(() => plnOpenBudgets()); await page.waitForTimeout(500);
    await page.fill('#pln-b-text', `Week, Location, Amount\n${mdY(TODAY)}, BL1, 9500\n${mdY(TODAY)}, BL14, 7000\nsoon, BL1, 5`);
    mins.push(await audit(page, `${tag} budgets`, ['#pln-sheet-root']));
    await page.evaluate(() => plnClose());
    void done;
  }
  console.log('Lowest contrast measured: ' + Math.min(...mins));
});

await b.close(); srv.close();
const failed = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  FAIL'} ${m}`);
console.log(`\nbrowser-live-planner: ${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
