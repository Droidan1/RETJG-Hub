// Labor › Hours: HR uploads Paylocity's Daily Retail Labor report, driven in a REAL BROWSER.
//
// 🛑 NOT PART OF `scripts/test.sh` (needs playwright-core and a Chromium). Run by hand:
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-labor-upload.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// 🔑 WHY. The parser has its own test; this is everything around it: PTO that must be typed before a
// save, hours given to a store, what is already saved and what replacing it asks, the grid landing on
// that week, unsaved grid edits surviving, a failed save losing nothing. Both themes and a phone.
// 🛑 And that no employee's name is in anything the page sends. The people here are invented.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:  npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';

import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { blockLiveApi } from './lib/no-live-api.mjs';
import { makeLaborReport } from './lib/labor-xls.mjs';
const root = process.env.DIST_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, r));
const URL0 = `http://localhost:${srv.address().port}/`;

const PEOPLE = [
  { home: 'BL1', name: 'ALPHA, ANN', work: [['BL1', 90.3334]], lunch: 0.5 },
  { home: 'BL1', name: 'BRAVO, BEN', work: [], off: 'PTOM' },
  { home: 'BL2', name: 'DELTA, DAN', work: [['BL2', 50.25]] },
  { home: 'BL4', name: 'ECHO, EVE', work: [['BL4', 41.5]] },
  { home: 'BL14', name: 'FOXTROT, FAY', work: [['BL14', 60], [['Unknown', 'Unknown', 'BL14BC', 'MI'], 2]] },
  { home: 'BL16', name: 'GOLF, GUS', work: [['BL16', 5]] },          // against a 50-hour budget: out of line
  { home: 'BL2', name: 'HOTEL, HAL', work: [], off: 'UTO' },           // unpaid: never added
];
const NAMES = /ALPHA|BRAVO|DELTA, D|ECHO, E|FOXTROT|GOLF|HOTEL, H|\bANN\b|\bBEN\b/;
const xls = (name, buffer) => ({ name, mimeType: 'application/vnd.ms-excel', buffer });
const DAY = xls('Daily Retail Labor.xls', makeLaborReport({ people: PEOPLE }));
const TWO_DAYS = xls('two days.xls', makeLaborReport({ people: PEOPLE, to: '2026-12-08', asOf: '2026-12-09' }));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — want ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
const b = await chromium.launch({ executablePath: CHROME });

async function open(theme, { role = 'admin', width = 1300, height = 1000 } = {}) {
  const ctx = await b.newContext({ timezoneId: 'America/New_York', viewport: { width, height }, hasTouch: width < 500 });
  const live = await blockLiveApi(ctx);
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.clock.setFixedTime(new Date('2026-12-08T15:00:00Z'));
  await page.addInitScript(({ theme, role }) => {
    try { localStorage.setItem('darkMode', String(theme === 'dark')); localStorage.setItem('bioPromptDismissed', '1'); } catch (e) {}
    // The worker's side: budget 50 a day per store, South Bend's Dec 7 already saved.
    window.__saved = { 'BL2|2026-12-07': 48 }; window.__pto = {}; window.__sent = []; window.__failNext = false;
    const real = window.fetch;
    window.fetch = async (u, o) => {
      const s = String(u), J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
      if (s.startsWith('https://api.retjghub.com/')) window.__sent.push(s + ' ' + ((o && o.body) || ''));
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'a@b.com', name: 'HR', role, stores: null, pages: {}, businesses: ['bl'] });
      const q = s.includes('?') ? new URL(s).searchParams : new URLSearchParams();
      const ALL = ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'];
      if (q.get('action') === 'labor') {
        const periods = [];
        for (let d = q.get('from'); d <= q.get('to'); d = new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)) {
          const byStore = {};
          for (const st of ALL) byStore[st] = { budgetHours: 50, actualHours: window.__saved[st + '|' + d] || 0, ptoHours: window.__pto[st + '|' + d] || 0, actualSales: 5000, budgetSales: 5000 };
          periods.push({ key: d, budgetHours: 250, actualHours: 0, budgetSales: 1, actualSales: 1, complete: false, byStore });
        }
        return J({ grain: 'd', stores: ALL, periods });
      }
      if (q.get('action') === 'labor-plan') return J({ week: q.get('week'), rate: 15, asmHours: 40, stores: [], byStore: {}, chain: null });
      if (q.get('action') === 'manual-override') {
        if (window.__failNext) { window.__failNext = false; return J({ error: 'x' }, 500); }
        const body = JSON.parse(o.body);
        window.__posts = (window.__posts || []).concat(body);
        for (const e of body.entries) { const k = e.store + '|' + e.date; window.__saved[k] = e.labor_hours; if (e.pto_hours !== undefined) window.__pto[k] = e.pto_hours; }
        return J({ ok: true, results: body.entries.map(e => ({ store: e.store, date: e.date, ok: true })) });
      }
      if (s.startsWith('https://api.retjghub.com/')) return window.__apiRest(s);
      return real(u, o);
    };
  }, { theme, role });
  await page.goto(URL0, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => { const n = document.getElementById('nav-labor'); return n && !n.classList.contains('hidden'); }, null, { timeout: 30000 });
  await page.evaluate(() => navigateToPage('labor'));
  return { ctx, page, errs, live, done: async (t) => {
    ok(!errs.length, `${t}: no page errors: ${errs.join(' | ')}`);
    ok(!live.length, `${t}: 🛑 nothing reached the live API: ${live.slice(0, 2).join(' ')}`);
    const sent = await page.evaluate(() => window.__sent.join('\n'));
    ok(sent.length > 100 && !NAMES.test(sent), `${t}: 🛑 no employee's name in anything sent`);
    await ctx.close();
  } };
}
const hoursTab = async (page) => { await page.click('#labor-tab-hours'); await page.waitForSelector('#labor-hours-grid input'); };
const upload = async (page, f) => {
  await page.setInputFiles('#labor-up-file', f);
  await page.waitForFunction(() => { const t = document.getElementById('labor-up-title'); return t && t.textContent !== 'Reading…'; });
};
const rows = (page) => page.$$eval('#labor-up-rows tr', trs => trs.map(tr => [...tr.cells].map(c => c.innerText.trim().split('\n')[0])));
const dialog = (page) => page.waitForSelector('[role=dialog]:visible').then(d => d.innerText());
const press = (page, t) => page.click(`[role=dialog]:visible button:text-is("${t}")`);
// The PTO note: shown (after its fade), where it is, and contrast of its text and of the dot on the box.
const tip = async (page) => { await page.waitForTimeout(200); return page.evaluate(() => {
  const n = document.getElementById('labor-pto-tip'); if (!n) return { shown: false };
  const cs = getComputedStyle(n), r = n.getBoundingClientRect(), dot = document.querySelector('[data-pto] span');
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const lum = (list) => { cv.clearRect(0, 0, 1, 1); for (const c of list) { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); }
    const f = [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const ratio = (a, z) => { const [hi, lo] = [lum(a), lum(z)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const box = []; for (let p = dot && dot.closest('div').querySelector('input'); p; p = p.parentElement) box.unshift(getComputedStyle(p).backgroundColor);
  return { shown: +cs.opacity > 0.9, text: n.textContent, inView: r.left >= 0 && r.right <= innerWidth && r.top >= 0,
    above: !!dot && r.bottom <= dot.getBoundingClientRect().top, contrast: ratio([cs.backgroundColor, cs.color], [cs.backgroundColor]),
    dot: dot ? ratio(['#fff', ...box, getComputedStyle(dot).backgroundColor], ['#fff', ...box]) : 0 };
}); };
const txt = (page, s) => page.$eval(s, n => n.textContent.trim());

// Every piece of text in the panel against the ground it is really painted on.
const lowContrast = (page, sel = '#labor-up *, #labor-up-btn') => page.evaluate((sel) => {
  const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const px = (list) => { cv.clearRect(0, 0, 1, 1); for (const c of list) { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); } return [...cv.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const lum = (v) => { const f = v.map(n => { n /= 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const out = []; let n = 0;
  for (const e of document.querySelectorAll(sel)) {
    if (e.tagName === 'OPTION' || !(e.matches('input,select') || [...e.childNodes].some(c => c.nodeType === 3 && c.data.trim()))) continue;
    const grounds = []; let dim = 1;
    for (let p = e; p; p = p.parentElement) { grounds.unshift(getComputedStyle(p).backgroundColor); dim *= +getComputedStyle(p).opacity; }
    if (dim < 1) continue;                                    // a disabled button
    const bg = px(['#fff', ...grounds]), fg = px(['#fff', ...grounds, getComputedStyle(e).color]);
    const [hi, lo] = [lum(fg), lum(bg)].sort((a, z) => z - a), r = (hi + 0.05) / (lo + 0.05); n++;
    if (r < 4.5) out.push(`${(e.id || e.textContent.trim()).slice(0, 30)} ${r.toFixed(2)}`);
  }
  return { n, out };
}, sel);

const bothThemes = ['light', 'dark'].map(async (theme) => {
  const { page, done } = await open(theme);
  await hoursTab(page);
  eq(await txt(page, '#labor-hours-title'), 'Week of Nov 29 – Dec 5', `${theme}: Hours opens on the last closed week`);

  // ── PTO has to be typed, and the store pick moves hours ──
  await upload(page, DAY);
  eq(await txt(page, '#labor-up-title'), 'Mon, Dec 7, 2026', `${theme}: the panel names the report's day`);
  eq(await rows(page), [['Coliseum', '90.33', '—', '90.33', '—'], ['South Bend', '50.25', '—', '50.25', '48'], ['Dupont', '41.5', '—', '41.5', '—'],
    ['Battle Creek', '60', '+2', '62', '—'], ['Indy East', '5', '—', '5', '—']], `${theme}: report, added, to save, saved now`);
  ok(await page.isDisabled('#labor-up-save'), `${theme}: Save is off while PTO is blank`);
  eq(await page.$$eval('[data-lu-hours]', n => n.length), 1, `${theme}: only the paid time off is asked for`);
  eq(await txt(page, '#labor-up-skipped'), 'Not added: UTO (1 person). Only PTO, code PTOM, counts as paid time off.', `${theme}: the unpaid time off is mentioned, and not added`);
  eq(await txt(page, '#labor-up-msg'), 'Enter PTO hours (0 to 24) for 1 person to save.', `${theme}: and it says why`);
  await page.click('[data-lu-hours]');
  await page.keyboard.type('80');
  ok(await page.isDisabled('#labor-up-save'), `${theme}: 80 hours of PTO in a day is not accepted`);
  await page.keyboard.press('Backspace');
  eq((await rows(page))[0], ['Coliseum', '90.33', '+8', '98.33', '—'], `${theme}: 8 PTO hours land on the person's home store`);
  ok(await page.$eval('[data-lu-hours]', n => n === document.activeElement && n.value === '8'), `${theme}: typing keeps the box`);
  ok(!(await page.isDisabled('#labor-up-save')), `${theme}: Save is on`);
  const stores = '[data-lu-store="1"]';
  await page.selectOption(stores, 'BL4');
  eq((await rows(page)).slice(2, 4).map(r => r[3]), ['43.5', '60'], `${theme}: picking another store moves the 2 hours`);
  await page.selectOption(stores, 'none');
  eq((await rows(page)).slice(2, 4).map(r => r[3]), ['41.5', '60'], `${theme}: Leave out counts them nowhere`);
  await page.selectOption(stores, 'BL14');
  const c = await lowContrast(page);
  ok(c.n > 25 && !c.out.length, `${theme}: ${c.n} texts ≥ 4.5:1 — ${c.out.join(', ')}`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/labor-upload-${theme}.png` });

  // ── A failed save loses nothing; Cancel sends nothing ──
  await page.click('#labor-up-save');
  const ask = await dialog(page);
  ok(/South Bend: replaces 48 saved hours with 50\.25\./.test(ask) && /Indy East: 5 hours is outside 25–250% of its 50-hour budget\./.test(ask) && !/Coliseum/.test(ask),
    `${theme}: only the replacement and the out-of-line store are asked about: ${ask}`);
  await press(page, 'Cancel');
  eq(await page.evaluate(() => (window.__posts || []).length), 0, `${theme}: Cancel sends nothing`);
  await page.evaluate(() => { window.__failNext = true; });
  await page.click('#labor-up-save'); await press(page, 'Save hours');
  await page.waitForSelector('[role=dialog]:visible:has-text("Could not save hours")');
  await press(page, 'OK');
  eq([await page.inputValue('[data-lu-hours]'), await page.isDisabled('#labor-up-save'), await txt(page, '#labor-up-save')], ['8', false, 'Save hours'], `${theme}: after a failed save the panel is as it was`);

  // ── The save ──
  await page.click('#labor-up-save'); await press(page, 'Save hours');
  await page.waitForFunction(() => /Saved 5 stores/.test(document.getElementById('labor-hours-status').textContent));
  eq(await page.evaluate(() => window.__posts), [{ markOverride: false, entries: [['BL1', 98.33, 8], ['BL2', 50.25, 0], ['BL4', 41.5, 0], ['BL14', 62, 0], ['BL16', 5, 0]]
    .map(([store, labor_hours, pto_hours]) => ({ store, date: '2026-12-07', labor_hours, pto_hours })) }], `${theme}: exactly store, date and hours are sent, without claiming the row`);
  ok(await page.$eval('#labor-up', n => n.classList.contains('hidden') && !n.innerHTML), `${theme}: the panel, names and all, is gone`);
  eq([await txt(page, '#labor-hours-title'), await txt(page, '#labor-week-label')], ['Week of Dec 6 – Dec 12', 'Dec 6 – Dec 12'], `${theme}: the grid opens the report's week`);
  eq(await page.inputValue('[data-hk="BL1|2026-12-07"]'), '98.33', `${theme}: with the hours in it`);
  ok((await page.evaluate(() => window.__sent.filter(u => u.includes('action=labor-plan')).pop())).includes('week=2026-12-26'), `${theme}: Planning moves with it, so no tab shows one week under another's name`);

  // Every box in the grid reads, the out-of-line one too: with no ground of its own it was white in dark.
  ok(await page.$eval('[data-hk="BL16|2026-12-07"]', n => n.value === '5' && n.className.includes('border-op-bad')), `${theme}: Indy East's 5 hours are flagged`);
  const g = await lowContrast(page, '#labor-hours-grid input');
  ok(g.n === 35 && !g.out.length, `${theme}: ${g.n} boxes ≥ 4.5:1 — ${g.out.join(', ')}`);

  // ── The dot: which hours include PTO, and how many ──
  eq(await page.$$eval('[data-pto]', n => n.map(b => b.id)), ['lh-pto-BL1|2026-12-07'], `${theme}: one dot, on the store-day with PTO`);
  ok(!(await tip(page)).shown, `${theme}: and its note is shut`);
  await page.hover('[data-pto]');
  const t = await tip(page);
  ok(t.shown && t.text === '8 PTO hours added for Mon, Dec 7', `${theme}: hovering says how many: ${JSON.stringify(t)}`);
  ok(t.inView && t.above, `${theme}: above the dot, on screen: ${JSON.stringify(t)}`);
  ok(t.contrast >= 4.5 && t.dot >= 3, `${theme}: note ${t.contrast.toFixed(2)}:1, dot ${t.dot.toFixed(2)}:1`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/labor-pto-${theme}.png` });
  await page.mouse.move(5, 5);
  ok(!(await tip(page)).shown, `${theme}: and it shuts when the pointer leaves`);
  await page.focus('[data-hk="BL1|2026-12-07"]');
  ok((await tip(page)).shown, `${theme}: the keyboard gets it from the box itself`);
  await page.keyboard.press('Tab');
  eq([(await tip(page)).shown, await page.evaluate(() => document.activeElement.dataset.hk)], [false, 'BL1|2026-12-08'], `${theme}: Tab still goes cell to cell`);

  // ── The same report again: nothing left to save ──
  await upload(page, DAY);
  await page.fill('[data-lu-hours]', '8');
  eq([await txt(page, '#labor-up-msg'), await page.isDisabled('#labor-up-save')], ['These hours are already saved.', true], `${theme}: uploading it twice changes nothing`);
  // …and with the PTO corrected, one store goes, in place, beside an unsaved grid edit.
  await page.fill('[data-lu-hours]', '4');
  await page.fill('[data-hk="BL4|2026-12-08"]', '41');
  await page.click('#labor-up-save');
  ok(/Coliseum: replaces 98\.33 saved hours with 94\.33\./.test(await dialog(page)), `${theme}: a correction asks`);
  await press(page, 'Save hours');
  await page.waitForFunction(() => /Saved 1 store /.test(document.getElementById('labor-hours-status').textContent));
  eq(await page.evaluate(() => window.__posts[1].entries), [{ store: 'BL1', date: '2026-12-07', labor_hours: 94.33, pto_hours: 4 }], `${theme}: only the store that changed is sent`);
  eq([await page.inputValue('[data-hk="BL1|2026-12-07"]'), await page.inputValue('[data-hk="BL4|2026-12-08"]')], ['94.33', '41'], `${theme}: the grid updates and the unsaved edit survives`);
  eq(await page.getAttribute('[data-pto]', 'aria-label'), '4 PTO hours added for Mon, Dec 7', `${theme}: and so does the dot`);

  // ── A report that can't be used ──
  await upload(page, TWO_DAYS);
  ok(/covers 12\/7\/2026 - 12\/8\/2026/.test(await txt(page, '#labor-up-error')) && !(await page.$('#labor-up-save')), `${theme}: two days in one report is refused, with the reason`);
  eq((await lowContrast(page)).out, [], `${theme}: the refusal reads ≥ 4.5:1`);
  await page.click('#labor-up-cancel');
  ok(await page.$eval('#labor-up', n => n.classList.contains('hidden')), `${theme}: Close clears it`);
  await done(theme);
});

// ── Unsaved edits in ANOTHER week: the save must not swap the grid out from under them ──
const otherWeek = async () => {
  const { page, done } = await open('light');
  await hoursTab(page);
  await page.fill('[data-hk="BL1|2026-12-01"]', '77');
  await upload(page, xls('clean.xls', makeLaborReport({ people: PEOPLE.filter(p => ['BL4'].includes(p.home)) })));
  ok(!(await page.$('#labor-up-items')), 'a report with nothing to decide shows no questions');
  await page.click('#labor-up-save');
  await page.waitForFunction(() => /Saved 1 store /.test(document.getElementById('labor-hours-status').textContent));
  eq([await txt(page, '#labor-hours-title'), await page.inputValue('[data-hk="BL1|2026-12-01"]')], ['Week of Nov 29 – Dec 5', '77'], 'the week being edited stays, edit and all');
  await done('other week');
};

// ── A day saved before the Hub kept PTO: the same report again adds the dot, and nothing else ──
const ptoOnly = async () => {
  const { page, done } = await open('light');
  await page.evaluate(() => { for (const [s, h] of [['BL1', 98.33], ['BL2', 50.25], ['BL4', 41.5], ['BL14', 62], ['BL16', 5]]) window.__saved[s + '|2026-12-07'] = h; });
  await hoursTab(page);
  await upload(page, DAY);
  await page.fill('[data-lu-hours]', '8');
  await page.click('#labor-up-save');                      // Coliseum is in budget and its total is the same: nothing to ask
  await page.waitForFunction(() => /Saved 1 store /.test(document.getElementById('labor-hours-status').textContent));
  eq(await page.evaluate(() => window.__posts[0].entries), [{ store: 'BL1', date: '2026-12-07', labor_hours: 98.33, pto_hours: 8 }], 'only the store with PTO is saved, its total unchanged');
  ok(await page.$('[id="lh-pto-BL1|2026-12-07"]'), 'and its dot appears');
  // Typed down below its own PTO, the PTO cannot still be in there.
  await page.fill('[data-hk="BL1|2026-12-07"]', '5');
  await page.click('#labor-hours-save'); await press(page, 'Save anyway');
  await page.waitForFunction(() => /Saved 1 cell/.test(document.getElementById('labor-hours-status').textContent));
  eq([await page.evaluate(() => window.__posts[1].entries), await page.$$eval('[data-pto]', n => n.length)],
    [[{ store: 'BL1', date: '2026-12-07', labor_hours: 5, pto_hours: 0 }], 0], 'fewer hours than the PTO takes the dot off');
  await done('PTO only');
};

// ── A phone ──
const phone = async () => {
  const { page, done } = await open('dark', { width: 375, height: 812 });
  await page.evaluate(() => { window.__saved['BL16|2026-12-04'] = 40; window.__pto['BL16|2026-12-04'] = 1; });
  await hoursTab(page);
  await upload(page, DAY);
  const fit = await page.evaluate(() => {
    const box = document.getElementById('labor-up'), r = box.getBoundingClientRect();
    return { spill: [...box.querySelectorAll('*')].filter(n => { const q = n.getBoundingClientRect(); return q.width && (q.right > r.right + 0.5 || q.left < r.left - 0.5); }).length,
      page: document.documentElement.scrollWidth - innerWidth, small: [...box.querySelectorAll('input,select')].filter(n => n.getBoundingClientRect().height < 40).length };
  });
  eq(fit, { spill: 0, page: 0, small: 0 }, 'phone: nothing spills sideways, and the boxes are 40px tall');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/labor-upload-phone.png` });
  await page.click('#labor-up-cancel');
  await page.locator('[data-pto]').scrollIntoViewIfNeeded();
  await page.tap('[data-pto]');
  const t = await tip(page);
  ok(t.shown && t.inView && t.text === '1 PTO hour added for Fri, Dec 4', `phone: a tap opens the note, on screen: ${JSON.stringify(t)}`);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/labor-pto-phone.png` });
  await page.tap('#labor-hours-title');
  ok(!(await tip(page)).shown, 'phone: a tap elsewhere shuts it');
  await done('phone');
};

// ── A manager has no Hours tab, so no upload ──
const manager = async () => {
  const { page, done } = await open('light', { role: 'manager' });
  ok(await page.$eval('#labor-tab-hours', n => n.classList.contains('hidden')), 'a manager gets no Hours tab');
  ok(!(await page.isVisible('#labor-up-btn')), 'and no upload button');
  await done('manager');
};

// Each case has its own browser context, so they run side by side.
for (const r of await Promise.allSettled([...bothThemes, otherWeek(), ptoOnly(), phone(), manager()])) ok(r.status === 'fulfilled', String(r.reason && r.reason.message).split('\n').slice(0, 4).join(' '));

await b.close(); srv.close();
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
