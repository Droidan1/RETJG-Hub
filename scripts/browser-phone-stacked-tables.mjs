// On a phone, Receiving's and Mark Out of Stock's tables are stacked lists, not sideways scrollers. A REAL BROWSER
// with real touch input, both themes.
//
// 🛑 NOT PART OF `scripts/test.sh` — needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-phone-stacked-tables.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// Problem Reports 252 and 291 (2026-12-16/17): "vertical swipe scrolled sideways in #mos-pane-mark / #ir-pallets".
// The tables sat in overflow-x:auto boxes 760–800 px wide on 390–440 px phones, and a thumb swipe that leans sideways
// is handed WHOLE to the box: the table slid sideways and the page did not scroll. Below 768 px each row is now a
// stacked list item (DESIGN.md §4.8, phone variant), from the same markup. On a 390 px phone, light and dark:
//   1. nothing on the page scrolls sideways (no box wider than itself, no page overflow);
//   2. a diagonal thumb swipe that starts ON a row scrolls the page, and moves nothing sideways (real touch events);
//   3. every field still reads, with its label; an empty field is left out, not printed as "—";
//   4. Edit / View / Remove are 40 px tap targets, and Edit still opens its dialog;
//   5. every text in the rows clears 4.5:1 against its composited background (computed, never a screenshot);
// and on a desktop the tables are unchanged: header row, labels hidden, the sideways box kept.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';

import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is not built. Run: bash scripts/build.sh\n'); process.exit(2);
}
const types = { '.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png','.svg':'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(8098, r));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────────
const TZ = 'America/New_York';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const NOW = new Date().toISOString();
const TRUCK = { id: 1, store: 'BL1', bol_no: '7679', ship_from: 'RM1', ship_from_addr: '1450 Atlantic Ave', ship_to: 'FW2',
  carrier: 'Arrive Logistics', trailer_no: '19353', seal_no: '4949941', pallet_count: 40, opened_by: 'Kevin R',
  opened_at: NOW, closed_at: null, month: TODAY.slice(0, 7) };
const PALLETS = [
  { id: 9, barcode: 'P-082626-725979', pallet_name: 'FG BL CONSUMABLES - FOOD - SNACKS', item_no: '50007', po: '14373', sup_ref: 'mix',
    units: 362, created_by_tag: 'Oo Aung', logged_at: NOW, dup_approved_by: null },
  { id: 8, barcode: 'PRM-10490-30', pallet_name: 'PALLET AMAZON IND8', item_no: '50201', po: '5036', sup_ref: null, units: 1,
    created_by_tag: 'Ranon Price', logged_at: NOW, dup_approved_by: 'Kevin R', dup_reason: 'tag reprinted' },
  ...Array.from({ length: 14 }, (_, i) => ({ id: 20 + i, barcode: `PRM-2${i}000-${i}`, pallet_name: `GM MIX PALLET ${i + 1}`,
    item_no: `5030${i}`, po: `60${i}`, sup_ref: null, units: 40 + i, created_by_tag: 'Dana F', logged_at: NOW, dup_approved_by: null })),
];
const TRUCKS = [{ ...TRUCK, received: 16, units: 950, dup_approved: 1 },
  { ...TRUCK, id: 2, bol_no: '7644', closed_at: NOW, received: 40, units: 11207, dup_approved: 0 }];
const MONTH = TODAY.slice(0, 7);
const MOS_ROWS = [
  { id: 1, kind: 'sticker', code: '3_50', item_no: '50038', description: 'HEALTH & BEAUTY', qty: 3, unit_cost_cents: 150,
    unit_price_cents: 350, reason: 'Damaged', logged_by: 'Alex M', logged_at: NOW, month: MONTH },
  { id: 2, kind: 'sticker', code: '12', item_no: '50110', description: null, qty: 1, unit_cost_cents: null,
    unit_price_cents: 1200, reason: 'Stolen', logged_by: 'Alex M', logged_at: NOW, month: MONTH },
  { id: 3, kind: 'pallet', code: 'PALLET', item_no: '50201', description: 'PALLET AMAZON IND8', qty: 1, unit_cost_cents: 18000,
    unit_price_cents: null, reason: 'Store Use', logged_by: '', logged_at: NOW, month: MONTH },
  ...Array.from({ length: 10 }, (_, i) => ({ id: 10 + i, kind: 'sticker', code: `${i + 2}_00`, item_no: `5004${i}`,
    description: `SEASONAL DECOR ${i + 1}`, qty: i + 1, unit_cost_cents: 100, unit_price_cents: 200 + i * 100,
    reason: 'Expired', logged_by: 'Alex M', logged_at: NOW, month: MONTH })),
];
const MOS_MONTHS = [{ month: MONTH, lines: MOS_ROWS.length, units: 60, pallets: 1, cost_cents: 30000, retail_cents: 90000,
  shrink_cents: 20000, store_use_cents: 18000, lines_without_cost: 1, lines_without_price: 1 }];

const b = await chromium.launch({ executablePath: CHROME });

async function open(theme, phone) {
  const ctx = await b.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: TZ, serviceWorkers: 'block' }
    : { viewport: { width: 1280, height: 900 }, timezoneId: TZ, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith('http://127.0.0.1:8098'), r => r.abort());
  await page.addInitScript(({ theme, TRUCK, PALLETS, TRUCKS, MOS_ROWS, MOS_MONTHS }) => {
    try { localStorage.setItem('darkMode', String(theme === 'dark')); localStorage.setItem('bioPromptDismissed', '1'); } catch (e) {}
    const J = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    window.fetch = async (u) => {
      const s = String(u && u.url ? u.url : u);
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'k@b.com', name: 'Kevin R', role: 'manager', stores: ['BL1'], pages: {}, businesses: ['bl'] });
      if (s.includes('truck-current')) return J({ ok: true, truck: TRUCK, pallets: PALLETS });
      if (s.includes('truck-list')) return J({ ok: true, rows: TRUCKS, truncated: false });
      if (s.includes('truck-approvers')) return J({ ok: true, names: ['Kevin R'] });
      if (s.includes('action=mos-list')) return J({ ok: true, rows: MOS_ROWS, months: MOS_MONTHS, truncated: false });
      return J({ ok: true });
    };
  }, { theme, TRUCK, PALLETS, TRUCKS, MOS_ROWS, MOS_MONTHS });
  await page.goto('http://127.0.0.1:8098/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && !document.getElementById('app')?.classList.contains('hidden'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  return { ctx, page, errs };
}

// What a row shows, how wide its box is, and whether anything on the page scrolls sideways.
const layout = (page, rowsSel, boxSel) => page.evaluate(({ rowsSel, boxSel }) => {
  const boxes = [...document.querySelectorAll(boxSel)].filter(x => x.getClientRects().length);
  const rows = [...document.querySelectorAll(rowsSel)].filter(x => x.getClientRects().length);
  const doc = document.scrollingElement;
  return {
    boxes: boxes.map(x => ({ sw: x.scrollWidth, cw: x.clientWidth, ox: getComputedStyle(x).overflowX })),
    pageSideways: doc.scrollWidth > window.innerWidth + 1,
    rows: rows.map(r => r.innerText.replace(/\s+/g, ' ').trim()),
    btnHeights: rows.flatMap(r => [...r.querySelectorAll('button')].filter(x => x.getClientRects().length).map(x => Math.round(x.getBoundingClientRect().height))),
    theadShown: [...document.querySelectorAll(boxSel + ' thead')].some(h => h.getClientRects().length && getComputedStyle(h).display !== 'none'),
  };
}, { rowsSel, boxSel });

// Contrast of every text in the rows against what is really painted behind it: the ancestors' backgrounds
// composited down to the first opaque one.
const contrast = (page, rowsSel) => page.evaluate((rowsSel) => {
  const P = (c) => { const m = (c.match(/[\d.]+/g) || []).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
  const over = (t, u) => { const a = t.a + u.a * (1 - t.a); return { r: (t.r * t.a + u.r * u.a * (1 - t.a)) / a, g: (t.g * t.a + u.g * u.a * (1 - t.a)) / a, b: (t.b * t.a + u.b * u.a * (1 - t.a)) / a, a }; };
  const bg = (el) => { const L = []; for (let e = el; e; e = e.parentElement) { const c = P(getComputedStyle(e).backgroundColor); if (c.a > 0) L.push(c); if (c.a >= 1) break; }
    let acc = { r: 255, g: 255, b: 255, a: 1 }; for (let i = L.length - 1; i >= 0; i--) acc = over(L[i], acc); return acc; };
  const lum = (c) => { const f = [c.r, c.g, c.b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const out = [];
  for (const row of document.querySelectorAll(rowsSel)) {
    if (!row.getClientRects().length) continue;
    for (const el of [row, ...row.querySelectorAll('*')]) {
      if (!el.getClientRects().length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const back = bg(el), fg = over(P(getComputedStyle(el).color), back);
      const [x, y] = [lum(fg), lum(back)].sort((p, q) => q - p);
      out.push({ text: el.textContent.trim().slice(0, 30), ratio: (x + 0.05) / (y + 0.05) });
    }
  }
  return out;
}, rowsSel);

// A thumb swipe up the screen that leans sideways, with real touch events, starting on `sel`.
async function thumbSwipe(page, sel) {
  await page.evaluate((sel) => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel);
  await page.waitForTimeout(300);
  const box = await page.locator(sel).boundingBox();
  const before = await page.evaluate(() => ({ y: document.scrollingElement.scrollTop,
    room: document.scrollingElement.scrollHeight - window.innerHeight - document.scrollingElement.scrollTop }));
  const cdp = await page.context().newCDPSession(page);
  const x0 = Math.min(box.x + box.width * 0.75, 360), y0 = box.y + box.height / 2;
  const pts = Array.from({ length: 14 }, (_, i) => ({ x: x0 - 9 * (i + 1), y: y0 - 13 * (i + 1) }));   // ~35° off vertical
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (const p of pts) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [p] }); await page.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(600);
  const after = await page.evaluate((sel) => {
    const box = document.querySelector(sel).closest('.ir-scroll, .mos-scroll');
    return { y: document.scrollingElement.scrollTop, left: box ? box.scrollLeft : 0 };
  }, sel);
  return { room: before.room, moved: after.y - before.y, sideways: after.left };
}

const SURFACES = {
  receiving: async (page) => { await page.evaluate(() => window.navigateToPage('inventory-receiver')); await page.waitForTimeout(900); },
  mos: async (page) => { await page.evaluate(() => window.navigateToPage('mos')); await page.waitForTimeout(900); },
};

for (const theme of ['light', 'dark']) {
  // ── Receiving, phone ──
  {
    console.log(`\n── Receiving · phone · ${theme} ──`);
    const { ctx, page, errs } = await open(theme, true);
    await SURFACES.receiving(page);
    const L = await layout(page, '#ir-pallets tbody tr', '#ir-pallets .ir-scroll');
    ok(L.boxes.length === 1 && L.boxes.every(x => x.sw <= x.cw + 1) && !L.pageSideways,
      `nothing scrolls sideways (${JSON.stringify(L.boxes)}, page sideways: ${L.pageSideways})`);
    ok(!L.theadShown, 'no header row: each field carries its own label');
    const r0 = L.rows[0] || '', r1 = L.rows[1] || '';
    ok(['P-082626-725979', 'FG BL CONSUMABLES - FOOD - SNACKS', 'Item # 50007', 'PO / WO 14373', 'Sup. Ref mix', '362 units', 'Built by Oo Aung', 'Received', 'Edit']
      .every(t => r0.includes(t)), `a pallet reads every field with its label ("${r0}")`);
    ok(r1.includes('1 unit') && !r1.includes('1 units') && !/Sup\. Ref/.test(r1) && !r1.includes('—') && r1.includes('dup ok'),
      `an empty field is left out, "1 unit" is singular, the dup badge stays ("${r1}")`);
    ok(L.btnHeights.length > 0 && L.btnHeights.every(h => h >= 40), `Edit is a 40 px tap target (${[...new Set(L.btnHeights)].join(', ')} px)`);
    const sw = await thumbSwipe(page, '#ir-pallets tbody tr:nth-child(4) td:nth-child(2)');
    ok(sw.room > 150, `the page has room to scroll below the list (${Math.round(sw.room)} px)`);
    ok(sw.moved > 60 && sw.sideways === 0, `a sideways-leaning thumb swipe on a row scrolls the page ${Math.round(sw.moved)} px and moves nothing sideways (${sw.sideways})`);
    const C = (await contrast(page, '#ir-pallets tbody tr')).filter(x => x.ratio < 4.5);
    ok(C.length === 0, `every text in the pallet rows clears 4.5:1` + (C.length ? ': ' + C.map(x => `"${x.text}" ${x.ratio.toFixed(2)}`).join(', ') : ''));
    // The truck history (the Trucks tab), the same way.
    await page.locator('#ir-tab-trucks').tap();
    await page.waitForTimeout(700);
    const T = await layout(page, '#ir-pane-trucks .ir-mo.open tbody tr', '#ir-pane-trucks .ir-mo.open .ir-scroll');
    const t0 = T.rows[0] || '';
    ok(T.boxes.length >= 1 && T.boxes.every(x => x.sw <= x.cw + 1), `the truck history does not scroll sideways (${JSON.stringify(T.boxes)})`);
    ok(['BOL 7679', 'From RM1', 'Carrier Arrive Logistics', 'Trailer 19353', 'pallets', 'units', 'Opened', 'OPEN', 'View'].every(x => t0.includes(x)) && !t0.includes('Down'),
      `an open truck reads every field, with no "Down" yet ("${t0}")`);
    ok(T.btnHeights.length > 0 && T.btnHeights.every(h => h >= 40), `View is a 40 px tap target (${[...new Set(T.btnHeights)].join(', ')} px)`);
    const TC = await contrast(page, '#ir-pane-trucks .ir-mo.open tbody tr'), TB = TC.filter(x => x.ratio < 4.5);
    ok(TC.length > 0 && TB.length === 0, `every text in the truck rows clears 4.5:1 (${TC.length} measured)` + (TB.length ? ': ' + TB.map(x => `"${x.text}" ${x.ratio.toFixed(2)}`).join(', ') : ''));
    await page.locator('#ir-tab-receive').tap();
    await page.waitForTimeout(500);
    await page.evaluate(() => document.getElementById('ir-pallets').scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', `phone-tables-receiving-${theme}.png`) });
    await page.locator('#ir-pallets tbody tr:first-child .ir-row-btn').tap();
    await page.waitForTimeout(400);
    ok(await page.isVisible('#ir-m-title'), 'tapping Edit still opens the pallet form');
    ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
  // ── MOS, phone ──
  {
    console.log(`\n── Mark Out of Stock · phone · ${theme} ──`);
    const { ctx, page, errs } = await open(theme, true);
    await SURFACES.mos(page);
    const L = await layout(page, '#mos-today tr', '#mos-pane-mark .mos-scroll');
    ok(L.boxes.length === 1 && L.boxes.every(x => x.sw <= x.cw + 1) && !L.pageSideways,
      `nothing scrolls sideways (${JSON.stringify(L.boxes)}, page sideways: ${L.pageSideways})`);
    ok(!L.theadShown, 'no header row: each field carries its own label');
    const r0 = L.rows[0] || '', r1 = L.rows[1] || '', r2 = L.rows[2] || '';
    ok(['3_50', 'Qty 3', 'HEALTH & BEAUTY', 'Item # 50038', 'Cost $4.50', '$1.50 ea', 'Retail $10.50', 'Damaged', 'Edit', 'Remove'].every(t => r0.includes(t)),
      `a line reads every field with its label ("${r0}")`);
    ok(r1.includes('Cost no cost on file') && r1.includes('Stolen') && !r1.includes('—'), `a line with no cost says so plainly, and no description is left out ("${r1}")`);
    ok(r2.includes('Pallet') && r2.includes('Retail none for a pallet'), `a pallet line reads as one ("${r2}")`);
    const sep = await page.evaluate(() => [...document.querySelectorAll('#mos-today tr')].slice(0, 3).map(r =>
      [...r.querySelectorAll('.mos-ea')].map(e => getComputedStyle(e, '::before').content)));
    ok(sep[0].every(c => c.includes('·')) && sep[1][0] === 'none' && sep[2].some(c => c === 'none'),
      `a per-unit price is set off with "·", a "no cost" / "none for a pallet" note is not (${JSON.stringify(sep)})`);
    ok(L.btnHeights.length > 0 && L.btnHeights.every(h => h >= 40), `Edit and Remove are 40 px tap targets (${[...new Set(L.btnHeights)].join(', ')} px)`);
    const sw = await thumbSwipe(page, '#mos-today tr:nth-child(4) td:nth-child(3)');
    ok(sw.room > 150, `the page has room to scroll below the list (${Math.round(sw.room)} px)`);
    ok(sw.moved > 60 && sw.sideways === 0, `a sideways-leaning thumb swipe on a line scrolls the page ${Math.round(sw.moved)} px and moves nothing sideways (${sw.sideways})`);
    const C = (await contrast(page, '#mos-today tr')).filter(x => x.ratio < 4.5);
    ok(C.length === 0, `every text in the lines clears 4.5:1` + (C.length ? ': ' + C.map(x => `"${x.text}" ${x.ratio.toFixed(2)}`).join(', ') : ''));
    await page.locator('#mos-today tr:first-child .mos-row-btn').first().tap();
    await page.waitForTimeout(400);
    ok(await page.locator('[role="dialog"]:visible, [aria-modal="true"]:visible').filter({ hasText: 'How many units?' }).count() > 0,
      'tapping Edit still asks how many units');
    await page.keyboard.press('Escape');
    // The Log tab's month table: the same rows, second table, after a tab switch (DESIGN.md §4.8 trap 8).
    await page.evaluate(() => window.mosSetTab ? window.mosSetTab('log') : document.getElementById('mos-tab-log').click());
    await page.waitForTimeout(500);
    const G = await layout(page, '#mos-pane-log .mos-mo.open tbody tr', '#mos-pane-log .mos-mo.open .mos-scroll');
    ok(G.boxes.length === 1 && G.boxes.every(x => x.sw <= x.cw + 1) && (G.rows[0] || '').includes('Qty 3') && (G.rows[0] || '').includes('Alex M'),
      `the Log's month table is stacked too, with who and when ("${G.rows[0] || ''}")`);
    await page.screenshot({ path: path.join(process.env.SHOT_DIR || '/tmp', `phone-tables-mos-${theme}.png`) });
    ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
  // ── Desktop: unchanged ──
  {
    console.log(`\n── desktop · ${theme} ──`);
    const { ctx, page, errs } = await open(theme, false);
    await SURFACES.receiving(page);
    const R = await layout(page, '#ir-pallets tbody tr', '#ir-pallets .ir-scroll');
    ok(R.theadShown && R.boxes[0] && R.boxes[0].ox === 'auto' && !/Item #|units/.test(R.rows[0] || ''),
      `Receiving keeps its table: header row, sideways box, no phone labels ("${(R.rows[0] || '').slice(0, 60)}")`);
    await SURFACES.mos(page);
    const M = await layout(page, '#mos-today tr', '#mos-pane-mark .mos-scroll');
    ok(M.theadShown && M.boxes[0] && M.boxes[0].ox === 'auto' && !/Qty |Item # /.test(M.rows[0] || ''),
      `MOS keeps its table: header row, sideways box, no phone labels ("${(M.rows[0] || '').slice(0, 60)}")`);
    ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
}

await b.close();
srv.close();
console.log(fail ? `\n${fail} FAILED` : `\nall ${pass} checks passed`);
process.exit(fail ? 1 : 0);
