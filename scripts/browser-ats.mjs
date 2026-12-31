// The ATS page (Brian, 2026-12-22), driven in a REAL BROWSER against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh`: it needs playwright-core and a Chromium. Run by hand:
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-ats.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-ats.mjs proves the worker. This proves the page: in every business's sidebar for admins and superusers and
// nobody else's, the numbers drawn, the order inside a section, costs, the item form, the notices, a phone with no sideways scroll, and every text
// ≥ 4.5:1 in all four themes. The sections run side by side, each in its own browser context.
// 🛑 Items and quantities are MADE UP: this repo is public.
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('\ndist/ is missing. Run `bash scripts/build.sh < /dev/null` first.\n'); process.exit(2); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const etDay = (back = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() - back * 864e5));
const bin = (n, q, wh = 'RM1-Wholesale') => [wh, '1A' + n, 'Room 2', q, '2026-12-18T13:05'];
const HID = ['9007', '9008', '9010', '9011'];   // not Finished Goods or Store Priced: in no number on the page
const PROC = { 9007: [['RM1-ABC_Processing', 9]], 9011: [['RM1-Packing', 50]], 9001: [['RM1-ABC_Processing', 500], ['RM1-Packing', 34]], 9002: [['RM1-XYZ_Processing', 6]], 9004: [['RM1-Induction', 70]], 9006: [['RM1-ABC_Processing', 88]] };
const answer = (o = {}) => ({ ok: true, export: { job: 501, completedAt: etDay() + 'T07:15', fetchedAt: new Date().toISOString(), rows: 60, warehouses: ['RM1-Wholesale', 'AD1'], left: { rows: 9, other: ['FG_Staging', '3E racks', 'OUT <i>'] }, kept: [] },
  processing: { job: 499, completedAt: etDay() + 'T06:02', rows: 5, bins: ['RM1-ABC_Processing', 'RM1-Packing <i>'] },
  // 9006 is only in processing, and nobody has sorted it: on that tab and not on ATS FG.
  items: [{ id: '9006', name: 'PROC ONLY GADGETS', section: null, uom: null, notes: '', rm1: 0, ad1: 0, bins: [] },{ id: '9001', name: 'BLUE WIDGETS - SPRING/SUMMER', section: 'Home', uom: 'Each', notes: '', cost: 1.5, costUom: 'Each', rm1: 1234, ad1: 0, bins: Array.from({ length: 20 }, (_, i) => bin(i + 1, 100 - i)) },
    { id: '9002', name: 'RED WIDGETS', section: 'Shoes', uom: 'Pallet', notes: 'Singles', cost: 200, costUom: 'Pallet', rm1: 12, ad1: 3, bins: [bin(30, 12), bin(1, 3, 'AD1')] },
    { id: '9005', name: 'EMPTY WIDGETS', section: 'Shoes', uom: 'Each', notes: '', cost: 3, costUom: 'Each', rm1: 0, ad1: 0, bins: [] },
    { id: '9003', name: 'NEW <b>GADGETS</b>', section: null, uom: null, notes: '', cost: 25, costUom: 'Case', rm1: 40, ad1: 0, bins: [bin(40, 40)] },
    { id: '9004', name: 'GREEN GADGETS', section: null, uom: null, notes: '', rm1: 900, ad1: 0, bins: [bin(41, 900)] },
    { id: '9007', name: 'UNCUT WIDGETS', section: 'Shoes', uom: 'Each', notes: '', rm1: 5000, ad1: 10, bins: [bin(50, 5000), bin(2, 10, 'AD1')], type: 'Raw Materials', hidden: true },
    { id: '9008', name: 'MIXED <b>LOT</b>', section: null, uom: null, notes: '', rm1: 7000, ad1: 0, bins: [bin(51, 7000)], type: 'Batch <i>', hidden: true },
    { id: '9010', name: 'OLD UNCUT WIDGETS', section: 'Home', uom: 'Each', notes: '', rm1: 0, ad1: 0, bins: [], type: 'Raw Materials', hidden: true },
    // Hidden, unsorted and only in processing: not on ATS FG at all, though SAP has committed some.
    { id: '9011', name: 'PACKED UNCUT WIDGETS', section: null, uom: null, notes: '', rm1: 0, ad1: 0, bins: [], type: 'Raw Materials', hidden: true }]
    .map(i => { const b = PROC[i.id] || []; return { type: 'Finished Goods', hidden: false, ...i, proc: b.reduce((t, x) => t + x[1], 0), procBins: b.map(([n, q]) => ['RM1-Wholesale', n, 'Room 2', q, '2026-12-21T16:05']) }; }),
  sections: ['Shoes', 'Home'], units: ['Each', 'Pallet', 'Case', 'Truck', 'Lot'],
  reserved: { at: new Date().toISOString(), items: { 9001: { name: 'BLUE WIDGETS - SPRING/SUMMER', reserved: 300, physical: 2000 }, 9002: { name: 'RED WIDGETS', reserved: 2, physical: 20 } } },
  types: { shown: ['Finished Goods', 'Store Priced'], readAt: new Date().toISOString(), error: null }, costs: { asOf: '2026-12-29' },
  // SAP: 9001 has enough, 9002 is 8 pallets short, 9003 is counted in cases there (and has no unit here), 9004 is not in SAP, 7777 is not on the page, 9007 is hidden.
  committed: { loadedAt: new Date(Date.now() - 4 * 60e3).toISOString(), status: { ok: true, error: null }, items: { 9001: { committed: 300, uom: 'Each' }, 9002: { committed: 20, uom: 'Pallet' }, 9003: { committed: 900, uom: 'Case' }, 9005: { committed: 0, uom: 'Each' }, 9007: { committed: 8000, uom: 'Each' }, 9011: { committed: 5, uom: 'Each' }, 7777: { committed: 2, uom: 'Each' } } },
  status: { at: new Date().toISOString(), ok: true, lastOkAt: new Date().toISOString(), error: null, reservedError: null, skipped: null }, ...o });

function mocks({ who, theme, biz, data }) {
  try { localStorage.setItem('darkMode', String(theme !== 'light')); localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1'); if (biz) sessionStorage.setItem('activeBusiness', biz); } catch (e) {}
  window.__calls = []; window.__d = data; window.__fail = {};
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  window.fetch = async (u, init = {}) => {
    const a = new URL(String(u), location.href).searchParams.get('action'), body = init.body ? JSON.parse(init.body) : null;
    window.__calls.push(body ? [a, body] : [a]);
    if (a === 'auth-me') return J(who);
    if (window.__fail[a]) { const f = window.__fail[a]; delete window.__fail[a]; return J(f.body, f.status); }
    if (a === 'ats') return window.__d ? J(window.__d) : J({ error: 'Run migration-117 first', code: 'MIGRATION_PENDING' }, 503);
    if (a === 'ats-item-save') { const it = window.__d.items.find(i => i.id === body.id); return J({ ok: true, item: { ...it, section: body.section || null, uom: body.uom || null, notes: body.notes || '' } }); }
    if (a === 'ats-refresh') { window.__d = { ...window.__d, export: { ...window.__d.export, job: body.useJob || 502 }, status: { ...window.__d.status, skipped: null }, stored: body.useJob || 502 }; return J(window.__d); }
    return J({ error: 'Forbidden' }, 403);
  };
}
const BIZ = { bl: { id: 'bl', name: 'Bargain Lane' }, ecom: { id: 'ecom', name: 'E-Commerce' }, live: { id: 'live', name: 'Live Sales' } };
const who = (role, ids = ['bl']) => ({ authenticated: true, email: role + '@example.com', name: 'Test', role, stores: role === 'manager' ? ['BL4'] : null, pages: {}, businesses: ids.map(i => BIZ[i]) });
const b = await chromium.launch({ executablePath: CHROME });
async function section(name, o, fn) {
  const ctx = await b.newContext({ viewport: { width: o.w || 1440, height: o.h || 900 }, isMobile: !!o.phone, hasTouch: !!o.phone, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage(), errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
    await page.addInitScript(mocks, { who: o.who, theme: o.theme || 'dark', biz: o.biz, data: o.data === undefined ? answer() : o.data });
    await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__calls?.some(c => c[0] === 'auth-me'), null, { timeout: 15000 });
    await page.waitForTimeout(900);
    await fn(page);
    check(!errs.length, `[${name}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  } catch (e) { check(false, `[${name}] stopped: ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { await ctx.close(); }
}
const go = async p => { await p.evaluate(() => window.navigateToPage('ats')); await p.waitForTimeout(500); };
const text = (p, s) => p.evaluate(x => document.querySelector(x)?.textContent.replace(/\s+/g, ' ').trim() || '', s);
const atsCalls = p => p.evaluate(() => window.__calls.filter(c => (c[0] || '').startsWith('ats')));
const CONTRAST = () => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }, lum = ([r, g, x]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(x);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; }, over = (f, g) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + g[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255]; const st = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue; const a = c.length > 3 ? c[3] : 1; if (!a) continue; st.push(c); if (a === 1) break; } for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const out = [];
  for (const el of document.querySelectorAll('#page-ats *')) {
    const val = /^(INPUT|SELECT)$/.test(el.tagName) && el.type !== 'checkbox';
    if (!val && ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || !el.getClientRects().length || el.tagName === 'OPTION') continue;
    const g = ground(el), [x, y] = [lum(over(parse(cs.color), g)), lum(g)].sort((m, n) => n - m);
    out.push([Math.round((x + 0.05) / (y + 0.05) * 100) / 100, (el.textContent || el.value || el.placeholder).trim().slice(0, 28), parseFloat(cs.fontSize)]);
  }
  return out;
};
const jobs = [];

// ── 1. who sees it, and where ────────────────────────────────────────────────
for (const [role, ids, biz, want] of [['admin', ['bl'], 'bl', true], ['superuser', ['bl', 'ecom', 'live'], 'bl', true], ['superuser', ['bl', 'ecom', 'live'], 'ecom', true], ['superuser', ['bl', 'ecom', 'live'], 'live', true], ['manager', ['bl'], 'bl', false], ['executive', ['bl'], 'bl', false]]) {
  jobs.push(section(`1 ${role} in ${biz}`, { who: who(role, ids) }, async p => {
    // Admins and superusers start on the Hub's picker, which has no sidebar.
    if (want) { await p.evaluate(x => window.enterBusiness(x), biz); await p.waitForTimeout(300); }
    eq(await p.evaluate(() => !!document.getElementById('nav-ats').offsetParent), want, `[${role} in ${biz}] ATS in the sidebar`);
    await go(p);
    eq(await p.evaluate(() => !document.getElementById('page-ats').classList.contains('hidden')), want, `[${role} in ${biz}] the page ${want ? 'opens' : 'refuses to open'}`);
    if (want) eq(await p.evaluate(() => !!document.getElementById('nav-ats').offsetParent), true, `[${role} in ${biz}] and stays in that business's sidebar`);
    if (!want) eq((await atsCalls(p)).length, 0, `[${role}] and nothing is asked for`);
  }));
}

// ── 2. the numbers, in four themes and on a phone ────────────────────────────
for (const [theme, phone] of [['dark', false], ['light', false], ['oled', false], ['halloween', false], ['dark', true], ['light', true]]) {
  const t = `${theme}${phone ? ' phone' : ''}`;
  jobs.push(section(`2 ${t}`, { who: who('admin'), theme, phone, w: phone ? 390 : 1440, h: phone ? 844 : 900 }, async p => {
    if (theme === 'oled' || theme === 'halloween') await p.evaluate(c => document.documentElement.classList.add(c), theme);
    eq(await p.evaluate(() => document.documentElement.classList.contains('dark')), theme !== 'light', `[${t}] the theme under test is on`);
    await go(p);
    check(/Exported .* at 7:15 AM \(today\)$/.test(await text(p, '#ats-sub')), `[${t}] says when it was exported: ${await text(p, '#ats-sub')}`);
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view h2')].map(h => h.textContent)), ['Shoes', 'Home', 'Unassigned'], `[${t}] sections in the list's order, Unassigned last`);
    check(await p.evaluate(() => !document.querySelector('#ats-tiles, .ats-tile')), `[${t}] no cards above the list`);
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-un tr.item')].map(r => r.dataset.atsId)), ['9004', '9003'], `[${t}] Unassigned, largest first`);
    check(await p.evaluate(() => !document.querySelector('#ats-view b') && document.querySelector('#ats-un').textContent.includes('NEW <b>GADGETS</b>')), `[${t}] a name with markup in it is text`);
    eq(await p.evaluate(() => ['9001', '9002', '9003', '9004', '9005'].map(id => { const c = document.querySelector(`tr.item[data-ats-id="${id}"] td:nth-child(8)`).cloneNode(true); c.querySelector('.ph')?.remove(); return c.textContent.trim(); })), ['300', 'Over by 820', '900 cases', '—', '0'], `[${t}] committed beside ATS: flagged only when short in the SAME unit, SAP's unit written when it differs`);
    eq(await p.evaluate(() => document.querySelector('tr.item[data-ats-id="9001"] td.lead').lastChild.textContent), '1,234', `[${t}] and not subtracted from RM1`);
    eq(await p.evaluate(() => ['9001', '9002', '9005', '9003', '9004'].map(id => [6, 7].map(n => { const c = document.querySelector(`tr.item[data-ats-id="${id}"] td:nth-child(${n})`).cloneNode(true); c.querySelector('.ph')?.remove(); return c.textContent.trim(); }))),
      [['$1.50', '$1,851'], ['$200.00', '$3,000'], ['$3.00', '$0'], ['$25.00 case', '—'], ['—', '—']], `[${t}] CPU, and Cost EXT over both warehouses; none without a unit, or for another unit's cost`);
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view .ats-right')].map(x => x.textContent)), ['15 pallets · $3,000 cost', '1,234 each · $1,851 cost', 'Units differ, so no total'], `[${t}] and each section's cost`);
    // Counted after each click: a row that opened would close again on the second.
    for (const c of ['desc', 'id']) { await p.click(`#ats-view tr.item[data-ats-id="9001"] td.${c}`); eq(await p.evaluate(() => document.querySelectorAll('#ats-view tr.more, #ats-view svg').length), 0, `[${t}] clicking a row's ${c} opens nothing`); }
    await p.click('#ats-view tr.item[data-ats-id="9001"] .ats-edit');
    eq(await p.evaluate(() => { const m = document.querySelector('#ats-view tr.more'), e = document.activeElement; return [[...m.querySelectorAll('label')].map(l => l.firstChild.textContent), /1A\d|Room 2|Region|Bin/.test(m.textContent), e.dataset.atsBtn, e.textContent, e.getAttribute('aria-expanded')]; }), [['Section', 'Unit', 'Note'], false, '9001', 'Close', 'true'], `[${t}] Edit opens the section, unit and note, with no bins or regions, and keeps focus`);
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#page-ats .ats-tw')].every(w => w.scrollWidth <= w.clientWidth + 1)), `[${t}] nothing scrolls sideways`);
    if (phone) eq(await p.evaluate(() => [...document.querySelectorAll('#page-ats button, #page-ats select')].filter(x => x.offsetParent && x.getBoundingClientRect().height < 40).map(x => x.textContent.trim().slice(0, 20))), [], `[${t}] every control is at least 40px tall`);
    check(/also has RM1 stock in FG_Staging, 3E racks, OUT <i>\. The ATS sheet leaves them out too\./.test(await text(p, '#ats-legend')), `[${t}] stock in bins that don't count is named`);
    check(/plus the 2E racks and the 2B_Shoes bin/.test(await text(p, '#ats-legend')) && !/left out/.test(await text(p, '#ats-notes')), `[${t}] the two extra RM1 bins are explained, with no notice when the export has them`);
    await p.click('[data-ats-view="proc"]');
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item')].map(r => [r.dataset.atsId, r.querySelector('td.lead').lastChild.textContent])), [['9002', '6'], ['9001', '534'], ['9006', '88'], ['9004', '70']], `[${t}] ATS Processing: only what is in processing, by section, an unsorted item too`);
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item td:nth-child(7)')].map(c => c.lastChild.textContent)), ['$1,200', '$801', '—', '—'], `[${t}] costed by what is in processing`);
    check(/^In processing at RM1.* at 6:02 AM \(today\)$/.test(await text(p, '#ats-sub')) && /^4 items in processing\. 2 aren't/.test(await text(p, '#ats-status')), `[${t}] and its own export time and count: ${await text(p, '#ats-sub')} | ${await text(p, '#ats-status')}`);
    check(await p.evaluate(() => { const m = document.querySelector('#ats-view tr.more'); return !!m && !/RM1-/.test(m.textContent); }), `[${t}] an open item stays open here, with no bins either`);
    check(/the same ones as the ATS sheet: RM1-ABC_Processing, RM1-Packing <i>\. ATS FG/.test(await text(p, '#ats-legend')), `[${t}] the bins it counts are named`);
    check(await p.evaluate(() => !/[Cc]ommitted|Over by/.test(document.querySelector('#ats-view').textContent + document.querySelector('#ats-legend').textContent) && !document.getElementById('ats-com-w').offsetParent), `[${t}] nothing about committed on this tab`);
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#page-ats .ats-tw')].every(w => w.scrollWidth <= w.clientWidth + 1)), `[${t}] processing: nothing scrolls sideways`);
    await p.click('[data-ats-view="fg"]');
    eq(await text(p, '#ats-hid-t'), "2 more in stock are hidden: 2 the WMS doesn't call Finished Goods or Store Priced (1 Raw Materials, 1 Batch <i>).", `[${t}] hidden items are counted and named by type, as text`);
    await p.click('#ats-hid-b'); await p.waitForTimeout(200);
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-hidden tr.item')].map(r => [...r.cells].map(c => c.lastChild.textContent.trim()))), [['9008', 'MIXED <b>LOT</b>', 'Batch <i>', 'Unassigned', '7,000', '0', '—'], ['9007', 'UNCUT WIDGETS', 'Raw Materials', 'Shoes', '5,000', '10', '8,000'], ['9010', 'OLD UNCUT WIDGETS', 'Raw Materials', 'Home', '0', '0', '—']], `[${t}] and listed on request, largest first`);
    check(/^3 items, 2 in stock$/.test(await text(p, '#ats-hidden .ats-cnt')), `[${t}] with the same in-stock count as the line above`);
    check(await p.evaluate(() => { const r = document.getElementById('ats-hidden').getBoundingClientRect(), bar = document.querySelector('#page-ats .sticky').getBoundingClientRect(); return r.top >= bar.bottom - 1 && r.top < innerHeight - 60; }), `[${t}] the list is brought into view, clear of the app bar`);
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#page-ats .ats-tw')].every(w => w.scrollWidth <= w.clientWidth + 1)), `[${t}] hidden list: nothing scrolls sideways`);
    await p.waitForTimeout(400);
    for (const v of ['fg', 'proc', 'reserved']) {
      await p.click(`[data-ats-view="${v}"]`); await p.waitForTimeout(400);
      const rows = await p.evaluate(CONTRAST), bad = rows.filter(r => r[0] < 4.5);
      check(rows.length > 25 && !bad.length, `[${t}] ${v}: every text ≥ 4.5:1 (${rows.length}, worst ${Math.min(...rows.map(r => r[0]))}) ${JSON.stringify(bad.slice(0, 5))}`);
      eq(rows.filter(r => r[2] < 11).length, 0, `[${t}] ${v}: nothing under 11px`);
      if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `ats-${v}-${t.replace(' ', '-')}.png`) });
    }
  }));
}

// ── 3. sorting an item, without losing what was typed ────────────────────────
jobs.push(section('3 save', { who: who('admin') }, async p => {
  await go(p);
  await p.click('#ats-view tr.item[data-ats-id="9003"] .ats-edit');
  await p.selectOption('[data-ats-form="9003"] [data-ats-field="section"]', 'Home');
  await p.selectOption('[data-ats-form="9003"] [data-ats-field="uom"]', 'Case');
  await p.fill('[data-ats-form="9003"] [data-ats-field="notes"]', 'ask "Pat" & co');
  await p.click('#ats-view tr.item[data-ats-id="9002"] .ats-edit');
  eq(await p.inputValue('[data-ats-form="9003"] [data-ats-field="notes"]'), 'ask "Pat" & co', 'opening another item keeps what was typed here');
  await p.evaluate(() => { window.__fail['ats-item-save'] = { status: 400, body: { error: 'Unknown section', code: 'BAD_SECTION' } }; });
  await p.click('[data-ats-save="9003"]'); await p.waitForTimeout(200);
  check(/Not saved\. Unknown section/.test(await text(p, '[data-ats-form="9003"] .ats-err')), 'a refusal is said beside the form');
  eq(await p.inputValue('[data-ats-form="9003"] [data-ats-field="section"]'), 'Home', 'and keeps the choices');
  await p.click('[data-ats-save="9003"]'); await p.waitForTimeout(200);
  eq((await atsCalls(p)).filter(c => c[0] === 'ats-item-save').pop()[1], { id: '9003', section: 'Home', uom: 'Case', notes: 'ask "Pat" & co' }, 'the save sends the item, section, unit and note');
  check(await p.evaluate(() => [...document.querySelectorAll('#ats-view .ats-panel')].find(x => x.querySelector('h2').textContent === 'Home').textContent.includes('GADGETS')), 'the item moves to its section');
  check(/^Saved 9003: Home, Case\./.test(await text(p, '#ats-status')), 'and the page says so');
  // Typing in search never loses the box, and filters both ways.
  await p.click('#ats-q'); await p.keyboard.type('red wid');
  eq(await p.evaluate(() => [document.activeElement.id, [...document.querySelectorAll('#ats-view tr.item')].map(r => r.dataset.atsId)]), ['ats-q', ['9002']], 'search keeps focus and finds by description');
  await p.fill('#ats-q', 'zzz'); check(/No items match “zzz”/.test(await text(p, '#ats-view')), 'and says when nothing matches');
  await p.fill('#ats-q', ''); await p.check('#ats-hide');
  check(await p.evaluate(() => !document.querySelector('tr.item[data-ats-id="9005"]')), 'hiding empty items hides the one with no stock');
  await p.uncheck('#ats-hide'); await p.check('#ats-com');
  eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item')].map(r => r.dataset.atsId).sort()), ['9001', '9002', '9003'], 'only the items SAP has committed');
  await p.uncheck('#ats-com');
  await p.click('[data-ats-view="reserved"]');
  check(await p.evaluate(() => !document.getElementById('ats-com-w').offsetParent), 'the committed filter is not offered on the Reserved tab');
  eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tbody tr')].map(r => [...r.querySelectorAll('.num')].map(c => c.lastChild.textContent))), [['300', '2,000', '1,234'], ['2', '20', '15']], 'reserved: reserved, in the warehouse and ATS FG side by side, nothing subtracted');
}));

// ── 4. what the page says when something is off ──────────────────────────────
jobs.push(section('4 not set up', { who: who('admin'), data: null }, async p => { await go(p); check(/item table is missing \(migration-117\)/.test(await text(p, '#ats-notes')), 'before the migration it says what is missing');
  await p.evaluate(d => { window.__d = d; }, answer()); await p.click('[data-ats-retry]'); await p.waitForTimeout(300); eq(await p.evaluate(() => document.querySelectorAll('#ats-view tr.item').length), 5, 'and Try again works'); }));
jobs.push(section('4 no export', { who: who('admin'), data: answer({ export: null, items: [], reserved: null }) }, async p => { await go(p); check(/checks for a new SkuStack export every 15 minutes/.test(await text(p, '#ats-view')), 'with no export yet it says how one arrives'); }));
jobs.push(section('4 old and skipped', { who: who('admin'), data: answer({ export: { job: 501, completedAt: etDay(5) + 'T07:15', rows: 60, warehouses: ['RM1-Wholesale'] }, status: { ok: true, skipped: { job: 502, completedAt: etDay() + 'T07:00', rows: 2, reason: 'small' } } }) }, async p => {
  await go(p); const n = await text(p, '#ats-notes');
  check(/No newer export has been run/.test(n) && /only 2 rows, against 60/.test(n), 'old numbers and an export that was kept out are both named: ' + n);
  await p.click('[data-ats-use]'); await p.waitForTimeout(300);
  eq((await atsCalls(p)).pop(), ['ats-refresh', { useJob: 502 }], 'Use it anyway asks for that export'); check(!/only 2 rows/.test(await text(p, '#ats-notes')), 'and the notice goes');
}));
jobs.push(section('4 AD1 missing, check fails', { who: who('admin'), data: answer({ items: answer().items.map(i => ({ ...i, ad1: null })) }) }, async p => {
  await go(p); eq(await p.evaluate(() => document.querySelector('tr.item[data-ats-id="9001"] td:nth-child(5)').lastChild.textContent), '—', 'a warehouse the export left out reads —, not 0');
  await p.evaluate(() => { window.__fail['ats-refresh'] = { status: 502, body: { error: 'Sellercloud token → 500', code: 'SYNC_FAILED' } }; });
  await p.click('#ats-refresh'); await p.waitForTimeout(300);
  check(/last good ones/.test(await text(p, '#ats-notes')) && await p.evaluate(() => document.querySelectorAll('#ats-view tr.item').length === 5 && !document.getElementById('ats-refresh').disabled), 'a failed check says so, keeps the numbers, and can be tried again');
}));

jobs.push(section('4 bins kept from an older export', { who: who('admin'), data: answer({ export: { ...answer().export, kept: [{ name: '2B_Shoes', job: 499, completedAt: '2026-12-22T13:09' }, { name: '2E <i>racks', job: 499, completedAt: '2026-12-22T13:09' }] } }) }, async p => {
  await go(p); check(/This export left out 2B_Shoes and 2E <i>racks, so RM1 uses the last count, from Tue, Dec 22 at 1:09 PM\./.test(await text(p, '#ats-notes')), 'bins the export left out are named, with the time their count is from: ' + await text(p, '#ats-notes'));
  await p.click('[data-ats-view="proc"]'); check(!/left out/.test(await text(p, '#ats-notes')), 'on ATS FG only');
}));
jobs.push(section('4 kept from two exports', { who: who('admin'), data: answer({ export: { ...answer().export, kept: [{ name: '2B_Shoes', job: 499, completedAt: '2026-12-22T13:09' }, { name: '2E racks', job: 480, completedAt: '2026-12-21T20:01' }] } }) }, async p => {
  await go(p); const n = await text(p, '#ats-notes'); check(/left out 2B_Shoes, so RM1 uses the last count, from Tue, Dec 22 at 1:09 PM\./.test(n) && /left out 2E racks, so RM1 uses the last count, from Mon, Dec 21 at 8:01 PM\./.test(n), 'two ages, two sentences: ' + n);
}));
jobs.push(section('4 racks only so far', { who: who('admin'), data: answer({ processing: null, items: answer().items.filter(i => i.id !== '9006').map(({ proc, procBins, ...i }) => i) }) }, async p => {
  await go(p); eq(await p.evaluate(() => [!!document.getElementById('ats-t-proc').offsetParent, document.querySelectorAll('#ats-view tr.item').length]), [false, 5], 'until an export of every bin there is no ATS Processing tab, and an older server half still draws ATS FG');
}));
jobs.push(section('4 old processing', { who: who('admin'), data: answer({ processing: { job: 400, completedAt: etDay(5) + 'T12:02', rows: 5, bins: ['RM1-Packing'] } }) }, async p => {
  await go(p); check(!/No newer export/.test(await text(p, '#ats-notes')), "old processing numbers are not ATS FG's problem");
  await p.click('[data-ats-view="proc"]'); check(/No newer export of every bin has been run/.test(await text(p, '#ats-notes')), 'but their own tab says so');
  await p.uncheck('#ats-hide'); eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item')].map(r => r.dataset.atsId)), ['9002', '9005', '9001', '9006', '9004'], 'showing empty ones adds the sorted items, not every unsorted rack item');
  await p.click('#ats-view tr.item[data-ats-id="9006"] .ats-edit'); await p.selectOption('[data-ats-form="9006"] [data-ats-field="section"]', 'Home'); await p.click('[data-ats-save="9006"]'); await p.waitForTimeout(200);
  check(await p.evaluate(() => [...document.querySelectorAll('#ats-view .ats-panel')].find(x => x.querySelector('h2').textContent === 'Home').textContent.includes('PROC ONLY')), 'an item can be sorted from here');
}));

// ── 5. SAP's half missing or old ─────────────────────────────────────────────
jobs.push(section('5 no SAP', { who: who('admin'), data: answer({ committed: null }) }, async p => {
  await go(p); eq(await p.evaluate(() => [document.querySelectorAll('#ats-s0 thead th').length, /Committed|SAP/.test(document.querySelector('#ats-view').textContent), !!document.getElementById('ats-com-w').offsetParent]), [9, false, false], 'with nothing from SAP there is no column and no filter');
}));
jobs.push(section('5 old SAP', { who: who('admin'), data: answer({ committed: { ...answer().committed, loadedAt: new Date(Date.now() - 3 * 36e5).toISOString(), status: { ok: false, error: 'no <i>route</i>' } } }) }, async p => {
  await go(p); const n = await text(p, '#ats-notes');
  check(/committed numbers are from .* The last check: no <i>route<\/i>\./.test(n), 'SAP numbers over an hour old say so, and why: ' + n);
  check(/committed an item that isn't in this list: 7777 \(2\)/.test(await text(p, '#ats-legend')), 'an item SAP has committed that is not on the page is named');
}));

// ── 6. only Finished Goods and Store Priced ──────────────────────────────────
jobs.push(section('6 hidden items', { who: who('admin') }, async p => {
  await go(p);
  const ids = () => p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item')].map(r => r.querySelector('td.id').textContent.trim())), btn = () => p.evaluate(() => { const x = document.getElementById('ats-hid-b'); return x.offsetParent ? [x.textContent, x.getAttribute('aria-expanded')] : null; });
  check(!(await ids()).some(i => HID.includes(i)) && /^4 items in stock\. 2 aren't in a section/.test(await text(p, '#ats-status')), 'hidden items are in no section and no count: ' + await text(p, '#ats-status'));
  check(/committed an item that isn't in this list: 7777 \(2\)\./.test(await text(p, '#ats-legend')), 'a hidden item SAP has committed is not reported as missing');
  check(/Only Finished Goods or Store Priced items are shown\. .*correct its type in SAP/.test(await text(p, '#ats-legend')) && !/No type/.test(await text(p, '#ats-body')), 'the rule, and how to bring one back, are explained');
  eq(await btn(), ['Show them', 'false'], 'the list is closed to begin with');
  await p.click('#ats-hid-b'); eq([await btn(), await p.evaluate(() => document.activeElement.id), (await ids()).slice(-3)], [['Hide them', 'true'], 'ats-hid-b', ['9008', '9007', '9010']], 'it opens, and the button keeps focus');
  await p.check('#ats-hide'); eq((await ids()).filter(i => HID.includes(i)), ['9008', '9007'], 'the stock filter applies to it'); await p.uncheck('#ats-hide');
  await p.check('#ats-com'); eq((await ids()).filter(i => HID.includes(i)), ['9007'], 'and the committed filter'); await p.uncheck('#ats-com');
  await p.click('#ats-hid-b'); eq([(await ids()).some(i => HID.includes(i)), await btn()], [false, ['Show them', 'false']], 'and closes');
  await p.fill('#ats-q', '9007'); eq([await ids(), await btn()], [['9007'], null], 'searching for a hidden item finds it, in the hidden list');
  await p.fill('#ats-q', 'blue'); eq(await ids(), ['9001'], 'a search that finds none leaves it out'); await p.fill('#ats-q', '');
  await p.click('[data-ats-view="proc"]'); eq(await text(p, '#ats-hid-t'), "2 more in processing are hidden: 2 the WMS doesn't call Finished Goods or Store Priced (2 Raw Materials).", 'ATS Processing counts its own');
  await p.click('#ats-hid-b'); eq(await p.evaluate(() => [...document.querySelectorAll('#ats-hidden tr.item')].map(r => [...r.cells].map(c => c.lastChild.textContent.trim()))), [['9011', 'PACKED UNCUT WIDGETS', 'Raw Materials', 'Unassigned', '50'], ['9007', 'UNCUT WIDGETS', 'Raw Materials', 'Shoes', '9']], 'and lists them with their processing quantity');
}));
jobs.push(section('6 reserved', { who: who('admin'), data: answer({ reserved: { at: new Date().toISOString(), items: { 9007: { name: 'UNCUT WIDGETS', reserved: 60, physical: 5010 } } } }) }, async p => {
  await go(p); await p.click('[data-ats-view="reserved"]');
  eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tbody tr')].map(r => [...r.cells].slice(0, 5).map(c => c.lastChild.textContent))), [['9007', 'UNCUT WIDGETS', 'Each', 'Hidden (Raw Materials)', '60']], 'Reserved for orders still lists every item, and says which are hidden');
  check(await p.evaluate(() => !document.getElementById('ats-hid').offsetParent) && /including the ones ATS FG hides/.test(await text(p, '#ats-legend')), 'with no hidden line of its own');
}));
jobs.push(section('6 no type', { who: who('admin'), data: answer({ items: answer().items.filter(i => !HID.includes(i.id)).map(i => i.id === '9004' ? { ...i, type: null } : i) }) }, async p => {
  await go(p); eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item .desc .ats-badge')].map(x => [x.closest('tr').dataset.atsId, x.textContent])), [['9004', 'No type']], 'an item with no WMS type is shown and flagged');
  check(/The WMS has no type for this item/.test(await text(p, '#ats-legend')) && await p.evaluate(() => !document.getElementById('ats-hid').offsetParent), 'and explained; with nothing hidden there is no hidden line');
}));
{
  const bare = answer().items.map(({ type, hidden, ...i }) => i), all = p => p.evaluate(() => document.querySelectorAll('#ats-view tr.item').length);
  jobs.push(section('6 older server half', { who: who('admin'), data: { ...answer({ items: bare }), types: undefined } }, async p => { await go(p); eq([await all(p), await text(p, '#ats-notes'), /items are shown/.test(await text(p, '#ats-legend'))], [8, '', false], 'a server without types: every item, and no claim about types'); }));
  jobs.push(section('6 types never read', { who: who('admin'), data: answer({ items: bare, types: { shown: ['Finished Goods', 'Store Priced'], readAt: null, error: 'no <i>route</i>' } }) }, async p => { await go(p); check(await all(p) === 8 && /Items of every type are showing, because .* The last check: no <i>route<\/i>\./.test(await text(p, '#ats-notes')), 'types never read: every item, and it says so: ' + await text(p, '#ats-notes')); }));
}
for (const [h, want] of [[2, false], [30, true]]) jobs.push(section(`6 types ${h} hours old`, { who: who('admin'), data: answer({ types: { shown: ['Finished Goods', 'Store Priced'], readAt: new Date(Date.now() - h * 36e5).toISOString(), error: 'no route' } }) }, async p => {
  await go(p); eq([/The item types are from .* The last check: no route\./.test(await text(p, '#ats-notes')), await p.evaluate(() => document.querySelectorAll('#ats-view tr.item').length)], [want, 5], `types ${h} hours old: ${want ? 'said' : 'not worth a notice'}, and still filtering`);
}));

// ── 7. Ecom in the description ───────────────────────────────────────────────
{
  const ec = (id, name, o) => ({ id, name, section: null, uom: null, notes: '', rm1: 0, ad1: 0, bins: [], proc: 0, procBins: [], type: 'Finished Goods', hidden: false, ...o });
  // 9020 and 9021 are finished goods; 9022 is hidden by its type already and counts there once; 9023 only contains the letters; 9025 is only in processing.
  const items = [...answer().items, ec('9020', 'FG ECOM <b>BOOTS</b>', { section: 'Shoes', uom: 'Each', rm1: 300, proc: 4 }), ec('9021', 'Fg e-commerce mix', { rm1: 200 }), ec('9022', 'RETURNS - ECOM', { rm1: 100, type: 'Raw Materials', hidden: true }), ec('9023', 'RECOMMENDED WIDGETS', { section: 'Home', uom: 'Each', rm1: 7 }), ec('9024', 'FG ECOM EMPTY', { section: 'Shoes', uom: 'Each' }), ec('9025', 'FG ECOM PACKED', { proc: 3 })];
  const committed = answer().committed; for (const id of [9020, 9025]) committed.items[id] = { committed: 9, uom: 'Each' };
  const reserved = { at: new Date().toISOString(), items: { 9020: { name: 'FG ECOM <b>BOOTS</b>', reserved: 5, physical: 300 } } };
  const shown = p => p.evaluate(() => [...document.querySelectorAll('#ats-view tr.item[data-ats-id]')].map(r => r.dataset.atsId).sort()), hid = p => p.evaluate(() => [...document.querySelectorAll('#ats-hidden tr.item')].map(r => [...r.cells].slice(0, 4).map(c => c.lastChild.textContent.trim())));
  jobs.push(section('7 ecom', { who: who('admin'), data: answer({ items, committed, reserved }) }, async p => {
    await go(p);
    eq(await shown(p), ['9001', '9002', '9003', '9004', '9005', '9023'], 'an item with Ecom in its description is not in the list; one that only contains the letters is');
    check(/^5 items in stock\. 2 aren't in a section/.test(await text(p, '#ats-status')), 'nor in the counts: ' + await text(p, '#ats-status'));
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view .ats-right')].map(x => x.textContent.split(' ·')[0])), ['15 pallets', '1,241 each', 'Units differ, so no total'], 'nor in the totals');
    eq(await text(p, '#ats-hid-t'), "5 more in stock are hidden: 3 the WMS doesn't call Finished Goods or Store Priced (2 Raw Materials, 1 Batch <i>) and 2 with Ecom in the description.", 'both reasons are said, and an item with both counts once');
    check(/Items with Ecom in the description are hidden too, whatever their type\./.test(await text(p, '#ats-legend')) && /in this list: 7777 \(2\)\./.test(await text(p, '#ats-legend')), 'the rule is explained, and one SAP has committed is not reported as missing');
    await p.click('#ats-hid-b');
    eq(await hid(p), [['9008', 'MIXED <b>LOT</b>', 'Batch <i>', 'Unassigned'], ['9007', 'UNCUT WIDGETS', 'Raw Materials', 'Shoes'], ['9020', 'FG ECOM <b>BOOTS</b>', 'Ecom', 'Shoes'], ['9021', 'Fg e-commerce mix', 'Ecom', 'Unassigned'], ['9022', 'RETURNS - ECOM', 'Raw Materials', 'Unassigned'], ['9010', 'OLD UNCUT WIDGETS', 'Raw Materials', 'Home'], ['9024', 'FG ECOM EMPTY', 'Ecom', 'Shoes']], 'the hidden list says why for each');
    await p.click('#ats-hid-b'); await p.fill('#ats-q', 'ecom'); eq([await shown(p), (await hid(p)).map(r => r[0])], [['9023'], ['9020', '9022', '9024']], 'a search still finds them, in the hidden list'); await p.fill('#ats-q', '');
    await p.click('[data-ats-view="proc"]'); check(!(await shown(p)).includes('9020') && /4 more in processing are hidden: .* and 2 with Ecom in the description\.$/.test(await text(p, '#ats-hid-t')), 'ATS Processing hides them too: ' + await text(p, '#ats-hid-t'));
    await p.click('[data-ats-view="reserved"]'); eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view tbody tr')].map(r => [...r.cells].slice(0, 5).map(c => c.lastChild.textContent))), [['9020', 'FG ECOM <b>BOOTS</b>', 'Each', 'Hidden (Ecom)', '5']], 'Reserved for orders keeps them, and says why');
    check(/including the ones ATS FG hides/.test(await text(p, '#ats-legend')), 'and explains it');
  }));
  // The name is enough: no types are needed for this rule.
  const bare = items.map(({ type, hidden, ...i }) => i);
  for (const types of [undefined, { shown: ['Finished Goods', 'Store Priced'], readAt: null, error: 'no route' }]) jobs.push(section('7 ecom without types', { who: who('admin'), data: { ...answer({ items: bare }), types } }, async p => {
    await go(p); eq([(await shown(p)).filter(i => /^902/.test(i)), await text(p, '#ats-hid-t')], [['9023'], '3 more in stock are hidden: 3 with Ecom in the description.'], 'with no types read, Ecom items are still hidden');
    await p.click('#ats-hid-b'); eq((await hid(p)).map(r => r[2]), ['Ecom', 'Ecom', 'Ecom', 'Ecom'], 'and listed');
  }));
}

// ── 8. the order inside a section, and what a section costs ──────────────────
{
  const it = (id, name, uom, rm1, o) => ({ id, name, section: 'Shoes', uom, notes: '', rm1, ad1: 0, bins: [], proc: 0, procBins: [], type: 'Finished Goods', hidden: false, ...o });
  // Loaded in the wrong order. 8009 has no unit but its name says pallet; 8010 is named like one and counted in units, so it is not one.
  const items = [it('8001', 'FG PLAIN', 'Each', 90000), it('8002', 'FG JCPS - PAIRS', 'Each', 500), it('8003', 'FG TJX - PAIRS', 'Each', 20), it('8004', 'FG TJX - BOOTS', 'Each', 300), it('8005', 'FGP PLAIN', 'Pallet', 999), it('8006', 'FGP JCPS - A', 'Pallet', 5),
    it('8007', 'FGP JCP B', 'Pallet', 50), it('8008', 'FGP TJX - A', 'Pallet', 1, { ad1: 1 }), it('8009', 'FGP TJX - B', null, 40, { cost: 200, costUom: 'Pallet' }), it('8010', 'FGP TJX - LOOSE', 'Each', 7), it('8011', 'FG TJXTRA', 'Case', 95000), it('8012', 'FGP TJX - HOME', 'Pallet', 3, { section: 'Home', cost: 200, costUom: 'Pallet' })]
    .map(i => i.id === '8005' ? { ...i, cost: 10, costUom: 'Pallet' } : i.id === '8001' ? { ...i, cost: 0.01, costUom: 'Case' } : i);
  const rows = (p, s) => p.evaluate(x => [...document.querySelectorAll(x + ' tbody tr')].map(r => r.dataset.atsId || r.textContent), s);
  for (const phone of [false, true]) jobs.push(section(`8 order${phone ? ' phone' : ''}`, { who: who('admin'), phone, w: phone ? 390 : 1280, h: 800, data: answer({ items }) }, async p => {
    await go(p);
    eq(await rows(p, '#ats-s0'), ['Pallets', '8009', '8008', '8007', '8006', '8005', 'Everything else', '8004', '8003', '8010', '8002', '8011', '8001'], 'pallets first, then the rest; in each TJX, JCPS, the others, most stock to least');
    eq(await rows(p, '#ats-s1'), ['8012'], 'a section with only pallets needs no headings');
    eq(await p.evaluate(() => [...document.querySelectorAll('#ats-view .ats-right')].map(x => x.textContent.split(' · ').pop())), ['$9,990 cost, 10 items not included', '$600 cost'], "a section's cost says how many items it leaves out");
    check(/Each section lists its pallets first/.test(await text(p, '#ats-legend')) && /copied from the RM1 ATS sheet on Dec 29, 2026, so they don't update/.test(await text(p, '#ats-legend')) && /has no Cost EXT because/.test(await text(p, '#ats-legend')), 'the order, the costs and a missing Cost EXT are explained');
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('#page-ats .ats-tw')].every(w => w.scrollWidth <= w.clientWidth + 1)), 'nothing scrolls sideways at 1280 or on a phone');
    await p.fill('#ats-q', 'jcp'); eq(await rows(p, '#ats-s0'), ['Pallets', '8007', '8006', 'Units', '8002'], 'a search keeps the order, and units alone are called units');
  }));
  // Between a phone and a desktop the table is wider than its box: it scrolls, the page does not, and Edit and its form stay in view.
  const wide = p => p.evaluate(() => { const m = document.getElementById('page-ats'); return [document.documentElement.scrollWidth <= innerWidth, m.scrollWidth <= m.clientWidth]; });
  const inView = (p, q) => p.evaluate(x => { const e = document.querySelector('#ats-s0 ' + x).getBoundingClientRect(), t = document.querySelector('#ats-s0 .ats-tw').getBoundingClientRect(); return e.left >= t.left - 1 && e.right <= t.right + 1; }, q);
  for (const w of [790, 820, 1024, 1180]) for (const costs of [true, false]) jobs.push(section(`8 ${w} wide${costs ? '' : ', no costs'}`, { who: who('admin'), w, h: 900, data: answer({ items: items.map(i => ({ ...i, proc: i.rm1 })), ...(costs ? {} : { costs: null }) }) }, async p => {
    await go(p); const t = `[${w}${costs ? '' : ', no costs'}]`;
    for (const v of ['proc', 'fg']) { await p.click(`[data-ats-view="${v}"]`); eq([await wide(p), await inView(p, '.ats-edit')], [[true, true], true], `${t} ${v}: the page doesn't slide sideways, and Edit is in view`); }
    const x = await p.evaluate(() => { const b = document.querySelector('#ats-s0 .ats-tw'); b.scrollLeft = 60; return b.scrollLeft; });
    if (w < 1180) check(x > 0, `${t} the table itself scrolls`);
    await p.click('#ats-s0 .ats-edit');
    eq([await p.evaluate(() => document.querySelector('#ats-s0 .ats-tw').scrollLeft), await inView(p, '.ats-edit'), await inView(p, '[data-ats-save]'), await inView(p, '.ats-form'), await wide(p)], [x, true, true, true, [true, true]], `${t} after Edit the table stays put, with Close, the form and Save in view`);
    await p.mouse.move(0, 0);   // a row under the pointer has its own background
    check(await p.evaluate(() => { const c = document.querySelector('#ats-s0 td.act'), r = c.getBoundingClientRect(); return !/rgba\(.*, 0\)|transparent/.test(getComputedStyle(c).backgroundColor) && c.contains(document.elementFromPoint(r.left + 3, r.top + r.height / 2)); }), `${t} and nothing shows through the Edit column`);
  }));
  jobs.push(section('8 RM1 only, and below zero', { who: who('admin'), data: answer({ export: { ...answer().export, warehouses: ['RM1-Wholesale'] }, items: [it('8021', 'FG A', 'Each', 100, { ad1: null, cost: 10, costUom: 'Each' }), it('8022', 'FG B', 'Each', -15, { ad1: null, cost: 10, costUom: 'Each' })] }) }, async p => {
    await go(p); eq(await text(p, '#ats-s0 .ats-right'), '85 each · $850 cost, RM1 only', "a section's cost adds up its rows, one below zero too, and says when AD1 isn't in it");
    check(/RM1 alone, because this export didn't cover AD1/.test(await text(p, '#ats-legend')), 'and so does the legend');
  }));
  jobs.push(section('8 large CPU', { who: who('admin'), w: 1280, data: answer({ items: [it('8031', 'FG TRUCKLOAD', null, 3, { cost: 12500, costUom: 'Truck' }), it('8032', 'FG PALLET', null, 3, { cost: 1250, costUom: 'Pallet' })] }) }, async p => {
    await go(p); eq(await p.evaluate(() => [...document.querySelectorAll('#ats-s0 td.cpu')].map(c => { const r = document.createRange(); r.selectNodeContents(c); const a = r.getBoundingClientRect(), b = c.getBoundingClientRect(); return [c.scrollWidth <= c.clientWidth, a.left >= b.left && a.right <= b.right]; })), [[true, true], [true, true]], 'a large CPU and its unit stay inside their column');
  }));
  jobs.push(section('8 no cost list', { who: who('admin'), data: answer({ costs: null, items: items.map(({ cost, costUom, ...i }) => i) }) }, async p => {
    await go(p); eq(await p.evaluate(() => [[...document.querySelectorAll('#ats-s0 th')].slice(0, 8).map(x => x.textContent), /\$|CPU/.test(document.getElementById('ats-body').textContent)]), [['Item #', 'Description', 'Unit', 'RM1', 'AD1', 'Committed (SAP)', 'Note', 'Edit'], false], 'until the list is loaded, or from an older server, there are no cost columns and no claims about cost');
  }));
}

await Promise.all(jobs);
await b.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
